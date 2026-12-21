import AppKit
import WebKit
import Darwin

// This private wrapper reuses the existing mobile-column UI. It does not
// change the Public / Registered / Team permissions or expose a native bridge.
private enum LocalApp {
    static let name = "VectorWA Local"
    static let port: UInt16 = 43178
    static let origin = URL(string: "http://127.0.0.1:43178")!

    static func isLocal(_ url: URL) -> Bool {
        url.scheme == "http" && url.host == "127.0.0.1" && url.port == Int(port)
            && url.user == nil && url.password == nil
    }

    static func isLocalBlob(_ url: URL) -> Bool {
        guard url.scheme == "blob", let inner = URL(string: String(url.absoluteString.dropFirst(5))) else { return false }
        return isLocal(inner)
    }

    static func canOpenExternally(_ url: URL) -> Bool {
        (url.scheme == "https" && url.host != nil && url.user == nil && url.password == nil)
            || url.scheme == "mailto"
    }

    static func publicKey(_ key: String) -> Bool {
        if key.hasPrefix("sb_publishable_") { return key.count > 20 }
        let parts = key.split(separator: ".")
        guard parts.count == 3 else { return false }
        var payload = String(parts[1]).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        payload += String(repeating: "=", count: (4 - payload.count % 4) % 4)
        guard let data = Data(base64Encoded: payload),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        return object["role"] as? String == "anon"
    }

    static func checkPort() throws {
        let socketFD = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard socketFD >= 0 else { throw AppError.message("The local connection could not be prepared.") }
        defer { Darwin.close(socketFD) }
        // Permit an immediate relaunch after old connections enter TIME_WAIT,
        // while an active listener still causes bind to fail.
        var reuse: Int32 = 1
        setsockopt(socketFD, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = port.bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let result = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(socketFD, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard result == 0 else {
            throw AppError.message("Another process is using VectorWA’s local connection. Close any other copy of VectorWA Local, then open this app again.")
        }
    }

    static func prepareRuntime(resources: URL, support: URL) throws -> URL {
        let fm = FileManager.default
        let source = resources.appendingPathComponent("server", isDirectory: true)
        let runtimeIDURL = resources.appendingPathComponent("runtime-id.txt")
        let idURL = fm.fileExists(atPath: runtimeIDURL.path)
            ? runtimeIDURL : source.appendingPathComponent(".next/BUILD_ID")
        let buildID = try String(contentsOf: idURL, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !buildID.isEmpty, buildID.count <= 160,
              buildID.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil else {
            throw AppError.message("The app’s local build is incomplete. Rebuild the Mac app before opening it.")
        }
        let runtimeRoot = support.appendingPathComponent("runtime", isDirectory: true)
        try fm.createDirectory(at: runtimeRoot, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let runtime = runtimeRoot.appendingPathComponent(buildID, isDirectory: true)
        let marker = runtime.appendingPathComponent(".vector-runtime-ready")
        if fm.fileExists(atPath: marker.path) && fm.fileExists(atPath: runtime.appendingPathComponent("server.js").path) {
            return runtime
        }
        let staging = runtimeRoot.appendingPathComponent("staging-" + UUID().uuidString, isDirectory: true)
        do {
            try fm.copyItem(at: source, to: staging)
            guard fm.fileExists(atPath: staging.appendingPathComponent("server.js").path) else {
                throw AppError.message("The bundled local server is missing. Rebuild the Mac app before opening it.")
            }
            try fm.createDirectory(at: staging.appendingPathComponent(".next/cache"), withIntermediateDirectories: true)
            try Data(buildID.utf8).write(to: staging.appendingPathComponent(".vector-runtime-ready"), options: .atomic)
            // An interrupted copy is generated app data, never personal notes.
            if fm.fileExists(atPath: runtime.path) { try fm.removeItem(at: runtime) }
            try fm.moveItem(at: staging, to: runtime)
            return runtime
        } catch {
            try? fm.removeItem(at: staging)
            throw error
        }
    }
}

private enum AppError: LocalizedError {
    case message(String)
    var errorDescription: String? {
        switch self { case .message(let message): return message }
    }
}

@MainActor
private final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var loadingView: NSView!
    private var loadingLabel: NSTextField!
    private var process: Process?
    private var outputPipe: Pipe?
    private var outputBuffer = ""
    private var startupTimer: Timer?
    private var serverAnnouncedReady = false
    private var serverReady = false
    private var isStopping = false
    private var failureShown = false
    private var log: FileHandle?
    private var lockFD: Int32 = -1
    private var outstandingDownloads: [WKDownload] = []

    private let fm = FileManager.default
    private var supportURL: URL {
        fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent(LocalApp.name, isDirectory: true)
    }
    private var logURL: URL {
        fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/VectorWA Local/server.log")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        makeMenu()
        makeWindow()
        NSApp.activate(ignoringOtherApps: true)
        do {
            try fm.createDirectory(at: supportURL, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            lockFD = Darwin.open(supportURL.appendingPathComponent("instance.lock").path, O_CREAT | O_RDWR, 0o600)
            guard lockFD >= 0, flock(lockFD, LOCK_EX | LOCK_NB) == 0 else {
                throw AppError.message("VectorWA Local is already running. Use its existing window or quit that copy first.")
            }
            try LocalApp.checkPort()
            try openLog()
            guard let resources = Bundle.main.resourceURL else { throw AppError.message("The app bundle is incomplete.") }
            let config = try readPublicConfig(resources: resources)
            let support = supportURL
            loadingLabel.stringValue = "Preparing your workspace…"
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                let result = Result { try LocalApp.prepareRuntime(resources: resources, support: support) }
                DispatchQueue.main.async {
                    guard let self, !self.isStopping else { return }
                    switch result {
                    case .success(let runtime):
                        do { try self.startServer(resources: resources, runtime: runtime, config: config) }
                        catch { self.showFailure(error.localizedDescription) }
                    case .failure(let error): self.showFailure(error.localizedDescription)
                    }
                }
            }
        } catch { showFailure(error.localizedDescription) }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        isStopping = true
        startupTimer?.invalidate()
        outputPipe?.fileHandleForReading.readabilityHandler = nil
        if let process, process.isRunning {
            process.terminate()
            // Do not leave an old server holding the stable origin after Quit.
            let deadline = Date().addingTimeInterval(1.5)
            while process.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.03) }
            if process.isRunning { Darwin.kill(process.processIdentifier, SIGKILL) }
        }
        try? log?.close()
        if lockFD >= 0 { flock(lockFD, LOCK_UN); Darwin.close(lockFD) }
    }

    private func readPublicConfig(resources: URL) throws -> [String: String] {
        let data = try Data(contentsOf: resources.appendingPathComponent("public-config.json"))
        guard let config = try JSONSerialization.jsonObject(with: data) as? [String: String],
              Set(config.keys) == Set(["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_ENABLE_PUBLIC_LAYER"]),
              let base = config["NEXT_PUBLIC_SUPABASE_URL"], let url = URL(string: base),
              url.scheme == "https", url.host != nil, url.user == nil, url.password == nil,
              let key = config["NEXT_PUBLIC_SUPABASE_ANON_KEY"], LocalApp.publicKey(key),
              config["NEXT_PUBLIC_ENABLE_PUBLIC_LAYER"] == "true" else {
            throw AppError.message("The app needs its public database connection settings. Rebuild it with the correct public configuration.")
        }
        return config
    }

    private func openLog() throws {
        try fm.createDirectory(at: logURL.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        // Start a fresh diagnostic log each launch; no session data is logged.
        fm.createFile(atPath: logURL.path, contents: nil, attributes: [.posixPermissions: 0o600])
        log = try FileHandle(forWritingTo: logURL)
    }

    private func startServer(resources: URL, runtime: URL, config: [String: String]) throws {
        let child = Process()
        child.executableURL = resources.appendingPathComponent("node")
        child.currentDirectoryURL = runtime
        // Monitor the native parent even after Force Quit or a native crash.
        // No Node API is exposed to the embedded browser.
        child.arguments = ["--eval", """
        const parent = Number(process.env.VECTOR_PARENT_PID);
        setInterval(() => {
          if (process.ppid !== parent) process.exit(0);
          try { process.kill(parent, 0); } catch { process.exit(0); }
        }, 1000).unref();
        require('./server.js');
        """]
        var environment = config
        environment["HOSTNAME"] = "127.0.0.1"
        environment["PORT"] = String(LocalApp.port)
        environment["NODE_ENV"] = "production"
        environment["VECTOR_DESKTOP_BUILD"] = "true"
        environment["VECTOR_PARENT_PID"] = String(getpid())
        environment["NEXT_TELEMETRY_DISABLED"] = "1"
        environment["HOME"] = fm.homeDirectoryForCurrentUser.path
        environment["TMPDIR"] = NSTemporaryDirectory()
        environment["PATH"] = "/usr/bin:/bin"
        environment["LANG"] = "en_US.UTF-8"
        child.environment = environment
        let pipe = Pipe()
        outputPipe = pipe
        child.standardOutput = pipe
        child.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty else { return }
            DispatchQueue.main.async { self?.consumeOutput(data) }
        }
        child.terminationHandler = { [weak self] child in
            DispatchQueue.main.async {
                guard let self, !self.isStopping else { return }
                self.serverReady = false
                self.showFailure("The local app stopped unexpectedly. Quit and reopen VectorWA Local. If it happens again, the diagnostic log can help identify the problem.")
            }
        }
        process = child
        loadingLabel.stringValue = "Opening VectorWA…"
        try child.run()
        startupTimer = Timer.scheduledTimer(withTimeInterval: 45, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, !self.serverReady else { return }
                self.showFailure("VectorWA took too long to start. Quit and reopen the app, or check its diagnostic log.")
            }
        }
    }

    private func consumeOutput(_ data: Data) {
        try? log?.write(contentsOf: data)
        outputBuffer += String(decoding: data, as: UTF8.self)
        if outputBuffer.count > 32_000 { outputBuffer = String(outputBuffer.suffix(16_000)) }
        guard !isStopping, !failureShown, !serverAnnouncedReady, process?.isRunning == true else { return }
        // A successful HTTP response alone could be another process on the port.
        // Only check HTTP after OUR child announces a successful bind/startup.
        let plain = outputBuffer.replacingOccurrences(of: "\u{001B}\\[[0-9;]*m", with: "", options: .regularExpression)
        if plain.contains("Ready in") {
            serverAnnouncedReady = true
            verifyServer(attemptsRemaining: 10)
        }
    }

    private func verifyServer(attemptsRemaining: Int) {
        guard !isStopping, !failureShown, process?.isRunning == true else { return }
        var request = URLRequest(url: LocalApp.origin.appendingPathComponent("robots.txt"))
        request.timeoutInterval = 2
        request.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession.shared.dataTask(with: request) { [weak self] _, response, error in
            DispatchQueue.main.async {
                guard let self, !self.isStopping, !self.failureShown, self.process?.isRunning == true else { return }
                if error == nil, let response = response as? HTTPURLResponse, response.statusCode == 200 {
                    self.startupTimer?.invalidate()
                    self.serverReady = true
                    self.webView.load(URLRequest(url: LocalApp.origin))
                } else if attemptsRemaining > 0 {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                        self.verifyServer(attemptsRemaining: attemptsRemaining - 1)
                    }
                } else {
                    self.showFailure("The app started, but its local page did not respond. Quit and reopen VectorWA Local.")
                }
            }
        }.resume()
    }

    private func makeWindow() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.translatesAutoresizingMaskIntoConstraints = false
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 850),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = LocalApp.name
        window.contentMinSize = NSSize(width: 390, height: 600)
        window.contentMaxSize = NSSize(width: 600, height: 1800)
        window.setFrameAutosaveName("VectorWALocalWindow")
        window.center()
        let content = window.contentView!
        content.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            webView.topAnchor.constraint(equalTo: content.topAnchor),
            webView.bottomAnchor.constraint(equalTo: content.bottomAnchor),
        ])
        loadingView = NSView(frame: content.bounds)
        loadingView.autoresizingMask = [.width, .height]
        loadingView.wantsLayer = true
        loadingView.layer?.backgroundColor = NSColor(calibratedRed: 14/255, green: 16/255, blue: 20/255, alpha: 1).cgColor
        let spinner = NSProgressIndicator()
        spinner.style = .spinning
        spinner.controlSize = .regular
        spinner.startAnimation(nil)
        loadingLabel = NSTextField(labelWithString: "Opening VectorWA…")
        loadingLabel.textColor = NSColor(calibratedWhite: 0.9, alpha: 1)
        loadingLabel.font = .systemFont(ofSize: 15)
        let stack = NSStackView(views: [spinner, loadingLabel])
        stack.orientation = .vertical
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        loadingView.addSubview(stack)
        content.addSubview(loadingView)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: loadingView.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: loadingView.centerYAnchor),
        ])
        window.makeKeyAndOrderFront(nil)
    }

    private func makeMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem()
        let appMenu = NSMenu(title: LocalApp.name)
        appMenu.addItem(withTitle: "About VectorWA Local", action: #selector(showAbout), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide VectorWA Local", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit VectorWA Local", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        main.addItem(appItem)

        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(.separator())
        for (title, action, key) in [("Cut", "cut:", "x"), ("Copy", "copy:", "c"), ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        let editItem = NSMenuItem(title: "Edit", action: nil, keyEquivalent: "")
        editItem.submenu = edit
        main.addItem(editItem)

        let view = NSMenu(title: "View")
        view.addItem(withTitle: "Back", action: #selector(goBack), keyEquivalent: "[")
        view.addItem(withTitle: "Forward", action: #selector(goForward), keyEquivalent: "]")
        view.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r")
        view.addItem(withTitle: "Home", action: #selector(goHome), keyEquivalent: "1")
        view.addItem(.separator())
        view.addItem(withTitle: "Open Current Page in Browser", action: #selector(openInBrowser), keyEquivalent: "")
        view.addItem(withTitle: "Open Diagnostic Log", action: #selector(openLogFile), keyEquivalent: "")
        let viewItem = NSMenuItem(title: "View", action: nil, keyEquivalent: "")
        viewItem.submenu = view
        main.addItem(viewItem)
        NSApp.mainMenu = main
    }

    @objc private func goBack() { if serverReady { webView.goBack() } }
    @objc private func goForward() { if serverReady { webView.goForward() } }
    @objc private func reload() { if serverReady { webView.reload() } }
    @objc private func goHome() { if serverReady { webView.load(URLRequest(url: LocalApp.origin)) } }
    @objc private func openInBrowser() {
        guard serverReady, let url = webView.url, LocalApp.isLocal(url) else { return }
        NSWorkspace.shared.open(url)
    }
    @objc private func openLogFile() { if fm.fileExists(atPath: logURL.path) { NSWorkspace.shared.open(logURL) } }
    @objc private func showAbout() {
        let alert = NSAlert()
        alert.messageText = LocalApp.name
        alert.informativeText = "Your personal VectorWA workspace runs on this Mac. Internet access connects it to the existing legislative database. Sign in to use your account watchlist and notes."
        alert.beginSheetModal(for: window)
    }

    private func showFailure(_ message: String) {
        guard !failureShown, !isStopping else { return }
        failureShown = true
        startupTimer?.invalidate()
        serverReady = false
        loadingView.isHidden = false
        loadingLabel.stringValue = "VectorWA could not open"
        let alert = NSAlert()
        alert.messageText = "VectorWA could not open"
        alert.informativeText = message
        alert.addButton(withTitle: "Quit")
        alert.addButton(withTitle: "Open Log")
        alert.beginSheetModal(for: window) { [weak self] response in
            if response == .alertSecondButtonReturn { self?.openLogFile() }
            NSApp.terminate(nil)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loadingView.isHidden = true }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { navigationFailed() }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { navigationFailed() }
    }

    private func navigationFailed() {
        guard serverReady, !isStopping else { return }
        loadingView.isHidden = true
        let alert = NSAlert()
        alert.messageText = "This page could not load"
        alert.informativeText = "Try reloading the page. Legislative data and account features need an internet connection."
        alert.addButton(withTitle: "Reload")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { [weak self] response in
            if response == .alertFirstButtonReturn { self?.reload() }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if LocalApp.isLocal(url) || LocalApp.isLocalBlob(url) {
            decisionHandler(navigationAction.shouldPerformDownload ? .download : .allow)
        } else if url.absoluteString == "about:blank" {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
            // Only user-activated links may hand off to another application.
            if navigationAction.navigationType == .linkActivated && LocalApp.canOpenExternally(url) {
                NSWorkspace.shared.open(url)
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let disposition = (navigationResponse.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        decisionHandler(!navigationResponse.canShowMIMEType || disposition.lowercased().hasPrefix("attachment") ? .download : .allow)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = navigationAction.request.url else { return nil }
        if LocalApp.isLocal(url) || LocalApp.isLocalBlob(url) {
            webView.load(navigationAction.request)
        } else if navigationAction.navigationType == .linkActivated && LocalApp.canOpenExternally(url) {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "VectorWA"
        alert.informativeText = message
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "VectorWA"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { register(download) }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { register(download) }

    private func register(_ download: WKDownload) {
        outstandingDownloads.append(download)
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.title = "Save VectorWA Export"
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.directoryURL = fm.urls(for: .downloadsDirectory, in: .userDomainMask).first
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.url : nil)
        }
    }

    func downloadDidFinish(_ download: WKDownload) { outstandingDownloads.removeAll { $0 === download } }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        outstandingDownloads.removeAll { $0 === download }
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        let alert = NSAlert()
        alert.messageText = "The export could not be saved"
        alert.informativeText = "Please try the export again."
        alert.beginSheetModal(for: window)
    }
}

// Small executable checks cover origin/credential boundaries without opening UI.
if CommandLine.arguments.contains("--self-test") {
    func require(_ condition: Bool, _ message: String) {
        if !condition { fputs("FAIL: \(message)\n", stderr); exit(1) }
    }
    require(LocalApp.isLocal(URL(string: "http://127.0.0.1:43178/search?q=HB")!), "local navigation")
    for value in ["https://127.0.0.1:43178", "http://127.0.0.1:80", "http://127.0.0.1.evil.test:43178", "http://user@127.0.0.1:43178", "http://localhost:43178", "file:///tmp/page.html"] {
        require(!LocalApp.isLocal(URL(string: value)!), "reject foreign origin: \(value)")
    }
    require(LocalApp.isLocalBlob(URL(string: "blob:http://127.0.0.1:43178/abc")!), "local export")
    require(!LocalApp.isLocalBlob(URL(string: "blob:https://evil.test/abc")!), "foreign blob")
    require(LocalApp.canOpenExternally(URL(string: "https://leg.wa.gov")!), "official link")
    require(LocalApp.canOpenExternally(URL(string: "mailto:example@example.com")!), "email link")
    for value in ["javascript:alert(1)", "file:///etc/passwd", "http://evil.test", "https://user:pass@example.com", "x-apple.systempreferences:com.apple.preference.security"] {
        require(!LocalApp.canOpenExternally(URL(string: value)!), "reject external scheme: \(value)")
    }
    require(LocalApp.publicKey("sb_publishable_example_public_key"), "publishable key")
    require(!LocalApp.publicKey("sb_secret_example_private_key"), "reject service key")
    for role in ["anon", "service_role"] {
        let payload = Data("{\"role\":\"\(role)\"}".utf8).base64EncodedString().replacingOccurrences(of: "=", with: "")
        require(LocalApp.publicKey("header.\(payload).signature") == (role == "anon"), "legacy role \(role)")
    }
    print("VectorWA native shell boundary checks passed.")
    exit(0)
}

MainActor.assumeIsolated {
    let application = NSApplication.shared
    let delegate = AppDelegate()
    application.setActivationPolicy(.regular)
    application.delegate = delegate
    withExtendedLifetime(delegate) { application.run() }
}
