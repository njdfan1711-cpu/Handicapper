// Runs Poppler's pdftotext -layout (WebAssembly) on the uploaded PDF, off the main thread.
// poppler.js/.wasm: @ai-ecoverse/wasm-poppler 26.12.0-4, GPL-2.0/3.0 (see LICENSE).
self.onmessage = e => {
  const errors = []
  let sent = false
  const reply = msg => { if (!sent) { sent = true; self.postMessage(msg) } }
  const finish = () => {
    try { reply({ text: self.Module.FS.readFile('/out.txt', { encoding: 'utf8' }) }) }
    catch { reply({ error: errors.join(' ') || 'The PDF could not be read.' }) }
  }
  self.Module = {
    thisProgram: 'pdftotext',
    noInitialRun: true,
    locateFile: path => (path.endsWith('.wasm') ? 'poppler.wasm' : path),
    preRun: [() => self.Module.FS.writeFile('/in.pdf', new Uint8Array(e.data))],
    onRuntimeInitialized: () => setTimeout(() => {
      try { self.Module.callMain(['-layout', '/in.pdf', '/out.txt']) } catch (err) { errors.push(String(err)) }
      finish()
    }),
    onAbort: what => reply({ error: 'PDF reader stopped: ' + what }),
    printErr: line => errors.push(line),
    print: () => {},
  }
  try { importScripts('poppler.js') } catch (err) { reply({ error: String(err) }) }
}
