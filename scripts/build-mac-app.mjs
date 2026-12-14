#!/usr/bin/env node
/** Personal, local-only macOS distribution. No Vercel access is required. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const appDir = path.join(repo, 'app')
const appName = 'VectorWA Local'
const bundleID = 'com.vectorwa.local'
const publicKeys = ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_ENABLE_PUBLIC_LAYER']
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex')

export function validatePublicConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('The public configuration must be a JSON object.')
  const unknown = Object.keys(input).filter(key => !publicKeys.includes(key))
  if (unknown.length) throw new Error(`Only public connection settings are allowed. Remove: ${unknown.join(', ')}`)
  let url
  try { url = new URL(input.NEXT_PUBLIC_SUPABASE_URL) } catch { throw new Error('Set NEXT_PUBLIC_SUPABASE_URL to the HTTPS Supabase project URL.') }
  if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/.test(url.hostname) || url.port || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Use the HTTPS Supabase project origin, without credentials, a port, or a path.')
  }
  const key = input.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (typeof key !== 'string') throw new Error('Set the public Supabase publishable or anon key.')
  if (!/^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(key)) {
    const parts = key.split('.')
    let payload
    try {
      if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) throw new Error()
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    } catch { throw new Error('Only a Supabase publishable key or an anon-role JWT can be bundled.') }
    if (payload.role !== 'anon') throw new Error('A privileged Supabase key cannot be bundled. Use the public anon key.')
    if (payload.ref && payload.ref !== url.hostname.split('.')[0]) throw new Error('The anon key belongs to a different Supabase project.')
  }
  if (input.NEXT_PUBLIC_ENABLE_PUBLIC_LAYER !== 'true') throw new Error('This personal build requires NEXT_PUBLIC_ENABLE_PUBLIC_LAYER to be the string "true".')
  return {
    NEXT_PUBLIC_SUPABASE_URL: url.origin,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: key,
    NEXT_PUBLIC_ENABLE_PUBLIC_LAYER: 'true',
  }
}

export function buildEnvironment(config, source = process.env, nodeExecutable = process.execPath) {
  // Never inherit service keys, NODE_OPTIONS, or build-tool injection settings.
  const env = Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ']
    .filter(key => typeof source[key] === 'string').map(key => [key, source[key]]))
  return {
    ...env,
    PATH: `${path.dirname(nodeExecutable)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    VECTOR_DESKTOP_BUILD: 'true',
    ...validatePublicConfig(config),
  }
}

export function assertNoEnvFiles(directory) {
  // Next also loads files from disk even when the process environment is clean.
  const files = fs.readdirSync(directory).filter(name => /^\.env(?:\.|$)/.test(name))
  if (files.length) throw new Error(`Move these app environment files outside the app directory before building: ${files.join(', ')}. This build accepts only --config.`)
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${path.basename(command)} failed (${result.signal || result.status}).`)
}

function hashTree(directory, ignored = new Set()) {
  const hash = crypto.createHash('sha256')
  function walk(current, relative = '') {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (ignored.has(entry.name)) continue
      const name = path.posix.join(relative, entry.name)
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full, name)
      else {
        hash.update(name).update('\0')
        hash.update(entry.isSymbolicLink() ? fs.readlinkSync(full) : fs.readFileSync(full)).update('\0')
      }
    }
  }
  walk(directory)
  return hash.digest('hex')
}

const sourceHash = () => hashTree(appDir, new Set(['node_modules', '.next', '.git', '.DS_Store', 'next-env.d.ts', 'tsconfig.tsbuildinfo']))
const readJSON = filename => JSON.parse(fs.readFileSync(filename, 'utf8'))
const exists = filename => fs.existsSync(filename)

function copy(source, target) {
  fs.cpSync(source, target, {
    recursive: true,
    dereference: true,
    filter: filename => !/^\.env(?:\.|$)/.test(path.basename(filename)) && path.basename(filename) !== '.DS_Store',
  })
}

function parseArgs(args) {
  const options = { skipBuild: false }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--skip-build') options.skipBuild = true
    else if (arg === '--config' || arg === '--node-license') {
      const value = args[++index]
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a filename.`)
      options[arg === '--config' ? 'config' : 'nodeLicense'] = path.resolve(value)
    } else if (arg === '--help') options.help = true
    else throw new Error(`Unknown option: ${arg}`)
  }
  return options
}

function readNodeLicense(filename) {
  const candidates = [filename, path.resolve(path.dirname(process.execPath), '../LICENSE'), path.resolve(path.dirname(process.execPath), '../share/doc/node/LICENSE')].filter(Boolean)
  const found = candidates.find(candidate => exists(candidate) && fs.statSync(candidate).isFile())
  if (!found) throw new Error(`Supply --node-license with the LICENSE file from the official Node.js ${process.version} distribution.`)
  const text = fs.readFileSync(found, 'utf8')
  if (!text.includes('Node.js') || !text.includes('Permission is hereby granted')) throw new Error('The Node.js license file is not recognized.')
  return text
}

function copyLicenses(resources, nodeLicense) {
  const licenses = path.join(resources, 'Licenses')
  fs.mkdirSync(licenses, { recursive: true })
  fs.writeFileSync(path.join(licenses, 'Node.txt'), nodeLicense)
  for (const name of ['LICENSE', 'LICENSE.md', 'LICENSE.txt']) {
    if (exists(path.join(repo, name))) copy(path.join(repo, name), path.join(licenses, `VectorWA-${name}`))
  }
  const fonts = path.join(appDir, 'app/fonts')
  if (exists(fonts)) {
    for (const name of fs.readdirSync(fonts).filter(name => /OFL\.txt$/.test(name) || name === 'sources.json' || name === 'README.md')) {
      copy(path.join(fonts, name), path.join(licenses, 'Fonts', name))
    }
  }
  // Standalone tracing need not include dependency license texts; preserve them.
  const modules = path.join(appDir, 'node_modules')
  for (const top of fs.readdirSync(modules).filter(name => !name.startsWith('.'))) {
    const names = top.startsWith('@') ? fs.readdirSync(path.join(modules, top)).map(name => `${top}/${name}`) : [top]
    for (const name of names) {
      const directory = path.join(modules, name)
      if (!fs.statSync(directory).isDirectory()) continue
      for (const file of fs.readdirSync(directory).filter(file => /^(licen[cs]e|copying|notice)([._-].*)?$/i.test(file))) {
        if (fs.statSync(path.join(directory, file)).isFile()) copy(path.join(directory, file), path.join(licenses, 'Packages', name.replace('/', '__'), file))
      }
    }
  }
}

function makeIcon(resources, scratch, env) {
  const source = path.join(appDir, 'public/apple-touch-icon.png')
  const iconset = path.join(scratch, 'VectorWA.iconset')
  fs.mkdirSync(iconset)
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const output = path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)
      const pixels = String(size * scale)
      const result = spawnSync('/usr/bin/sips', ['-z', pixels, pixels, source, '--out', output], { env, encoding: 'utf8' })
      if (result.status !== 0) throw new Error(`Could not generate the app icon: ${result.stderr || result.error || result.status}`)
    }
  }
  run('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(resources, 'VectorWA.icns')], { env })
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log('Usage: node scripts/build-mac-app.mjs --config /path/public-config.json --node-license /path/Node-LICENSE [--skip-build]')
    return
  }
  if (process.platform !== 'darwin') throw new Error('Build the Mac application on macOS with Xcode command-line tools installed.')
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Use Node.js 22 or newer to build this app.')
  if (!options.config) throw new Error('Supply --config with the three public connection settings. See desktop/README.md.')
  const config = validatePublicConfig(readJSON(options.config))
  assertNoEnvFiles(appDir)
  const nodeLicense = readNodeLicense(options.nodeLicense)
  const env = buildEnvironment(config)
  const source = sourceHash()
  const configHash = sha256(JSON.stringify(config))
  const nextDir = path.join(appDir, '.next')
  const stampFile = path.join(nextDir, 'vectorwa-desktop-build.json')
  const stampExpected = { source, configHash, node: process.version, platform: process.platform, arch: process.arch }
  if (options.skipBuild) {
    if (!exists(stampFile)) throw new Error('No matching desktop build was recorded. Run without --skip-build first.')
    const stamp = readJSON(stampFile)
    if (Object.entries(stampExpected).some(([key, value]) => stamp[key] !== value)) throw new Error('The source, public settings, or build runtime changed. Run without --skip-build.')
    if (stamp.buildID !== fs.readFileSync(path.join(nextDir, 'BUILD_ID'), 'utf8').trim()) throw new Error('The Next.js build was replaced. Run without --skip-build.')
  } else {
    console.log('Building the local application with public connection settings…')
    run(process.execPath, [path.join(appDir, 'node_modules/next/dist/bin/next'), 'build'], { cwd: appDir, env })
    if (source !== sourceHash()) throw new Error('Application source changed during the build. Build again after edits finish.')
    const buildID = fs.readFileSync(path.join(nextDir, 'BUILD_ID'), 'utf8').trim()
    fs.writeFileSync(stampFile, JSON.stringify({ ...stampExpected, buildID }, null, 2) + '\n')
  }
  const standalone = path.join(nextDir, 'standalone')
  const entry = exists(path.join(standalone, 'server.js')) ? '' : exists(path.join(standalone, 'app/server.js')) ? 'app' : null
  if (entry === null) throw new Error('Next.js did not produce a standalone server. Check VECTOR_DESKTOP_BUILD in app/next.config.ts.')
  if (readJSON(path.join(nextDir, 'required-server-files.json')).config.output !== 'standalone') throw new Error('This is not a standalone Next.js build.')
  const versionText = fs.readFileSync(path.join(appDir, 'lib/version.js'), 'utf8')
  const version = versionText.match(/export const VERSION\s*=\s*['"](\d+\.\d+\.\d+)['"]/)?.[1]
  if (!version) throw new Error('Could not read the application version.')
  const dist = path.join(repo, 'dist')
  fs.mkdirSync(dist, { recursive: true })
  if (fs.lstatSync(dist).isSymbolicLink()) throw new Error('The dist directory must not be a symbolic link.')
  const output = path.join(dist, `${appName}.app`)
  if (exists(output)) {
    const marker = path.join(output, 'Contents/Resources/vectorwa-package.json')
    if (fs.lstatSync(output).isSymbolicLink() || !exists(marker) || readJSON(marker).bundleID !== bundleID) throw new Error('The output already exists and is not a package created by this script. Move it aside first.')
  }
  const scratch = fs.mkdtempSync(path.join(dist, '.vectorwa-package-'))
  const staging = path.join(scratch, `${appName}.app`)
  const contents = path.join(staging, 'Contents')
  const resources = path.join(contents, 'Resources')
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true })
  fs.mkdirSync(resources, { recursive: true })
  try {
    const server = path.join(resources, 'server')
    copy(standalone, server)
    const serverApp = path.join(server, entry)
    copy(path.join(nextDir, 'static'), path.join(serverApp, '.next/static'))
    copy(path.join(appDir, 'public'), path.join(serverApp, 'public'))
    if (entry) {
      fs.writeFileSync(path.join(server, 'server.js'), "require('./app/server.js')\n")
      fs.mkdirSync(path.join(server, '.next'), { recursive: true })
      copy(path.join(nextDir, 'BUILD_ID'), path.join(server, '.next/BUILD_ID'))
    }
    const runtimeID = hashTree(server)
    fs.writeFileSync(path.join(resources, 'runtime-id.txt'), runtimeID + '\n')
    fs.writeFileSync(path.join(resources, 'public-config.json'), JSON.stringify(config, null, 2) + '\n')
    copy(process.execPath, path.join(resources, 'node'))
    fs.chmodSync(path.join(resources, 'node'), 0o755)
    copyLicenses(resources, nodeLicense)
    makeIcon(resources, scratch, env)
    const target = `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos13.0`
    run('/usr/bin/xcrun', ['swiftc', '-O', '-target', target, '-framework', 'AppKit', '-framework', 'WebKit', path.join(repo, 'desktop/macos/VectorWA.swift'), '-o', path.join(contents, 'MacOS/VectorWALocal')], { env })
    fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>${appName}</string>
  <key>CFBundleDisplayName</key><string>${appName}</string>
  <key>CFBundleIdentifier</key><string>${bundleID}</string>
  <key>CFBundleExecutable</key><string>VectorWALocal</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>CFBundleIconFile</key><string>VectorWA.icns</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSAppTransportSecurity</key><dict>
    <key>NSAllowsLocalNetworking</key><true/>
    <key>NSExceptionDomains</key><dict>
      <key>localhost</key><dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>
      <key>127.0.0.1</key><dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>
    </dict>
  </dict>
</dict></plist>
`)
    fs.writeFileSync(path.join(resources, 'vectorwa-package.json'), JSON.stringify({ bundleID, version, runtimeID, buildID: fs.readFileSync(path.join(nextDir, 'BUILD_ID'), 'utf8').trim(), configHash, node: process.version, architecture: process.arch }, null, 2) + '\n')
    run('/usr/bin/plutil', ['-lint', path.join(contents, 'Info.plist')], { env })
    run('/usr/bin/codesign', ['--force', '--sign', '-', path.join(resources, 'node')], { env })
    run('/usr/bin/codesign', ['--force', '--sign', '-', staging], { env })
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', staging], { env })
    // Replace only our own previous package, and keep it until the new one exists.
    const previous = path.join(scratch, 'previous.app')
    if (exists(output)) fs.renameSync(output, previous)
    try { fs.renameSync(staging, output) } catch (error) {
      if (exists(previous)) fs.renameSync(previous, output)
      throw error
    }
    console.log(`Built ${output}`)
    console.log('This personal app still uses Supabase and GitHub sync online. No private server credentials were bundled.')
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
