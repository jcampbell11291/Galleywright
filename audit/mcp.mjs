import { spawn } from 'node:child_process'
const c = spawn(process.argv[2], ['--mcp']); c.stdout.on('data', (d) => console.log('OUT', String(d).slice(0, 300))); c.stderr.on('data', (d) => console.log('ERR', String(d).slice(0, 300)))
const say = (o) => c.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
setTimeout(() => say({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'audit', version: '1' } } }), 4000)
setTimeout(() => { say({ method: 'notifications/initialized' }); say({ id: 2, method: 'tools/call', params: { name: 'get_outline', arguments: {} } }) }, 6000)
setTimeout(() => c.stdin.end(), 15000); setTimeout(() => process.exit(), 18000)
