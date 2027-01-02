import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyFilePreview,
  containsUnsafeBinaryContent,
  isSafeSvgDataUrl,
  validatePreviewFile,
} from '../src/renderer/lib/filePreviewPolicy.ts';

test('routes html/htm/xhtml/svg to browser when desktop preview is available and blocks otherwise', () => {
  for (const path of ['/w/index.html', '/w/page.htm', '/w/doc.xhtml', '/w/logo.svg']) {
    assert.equal(classifyFilePreview(path, { browserPreviewSupported: true }).kind, 'browser');
    assert.deepEqual(classifyFilePreview(path, { browserPreviewSupported: false }), {
      kind: 'unsupported',
      reason: 'browser-required',
      formatLabel: path.slice(path.lastIndexOf('.')),
    });
  }
});

test('allows only whitelisted safe formats and rejects binaries/unknown extensions', () => {
  assert.deepEqual(classifyFilePreview('/w/pic.png'), { kind: 'image', mimeType: 'image/png' });
  assert.deepEqual(classifyFilePreview('/w/README.md'), { kind: 'markdown' });
  assert.deepEqual(classifyFilePreview('/w/app.ts'), { kind: 'code', language: 'typescript' });
  assert.deepEqual(classifyFilePreview('/w/Dockerfile'), { kind: 'code', language: 'dockerfile' });
  for (const blocked of ['/w/doc.pdf', '/w/archive.zip', '/w/bin.exe', '/w/mod.wasm', '/w/data.sqlite', '/w/foo.unknown']) {
    assert.equal(classifyFilePreview(blocked, { browserPreviewSupported: true }).kind, 'unsupported');
  }
});

test('rejects injection attempts via MIME spoofing, malformed data URLs, or NUL-byte disguised text', () => {
  assert.equal(
    validatePreviewFile({ path: '/w/a.png', mimeType: 'image/svg+xml', dataUrl: 'data:image/png;base64,AAAA' }).ok,
    false,
  );
  assert.equal(
    validatePreviewFile({ path: '/w/a.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA"onerror=1' }).ok,
    false,
  );
  assert.equal(
    validatePreviewFile({ path: '/w/notes.txt', mimeType: 'text/plain', text: 'hello\u0000world' }).ok,
    false,
  );
  assert.equal(
    validatePreviewFile({ path: '/w/notes.txt', mimeType: 'text/html', text: '<script>alert(1)</script>' }).ok,
    false,
  );
  assert.equal(containsUnsafeBinaryContent('plain utf-8 text\nline 2'), false);
  assert.equal(isSafeSvgDataUrl('data:image/svg+xml;base64,PHN2Zy8+'), true);
  assert.equal(isSafeSvgDataUrl('data:image/svg+xml,<svg/>'), false);
});
