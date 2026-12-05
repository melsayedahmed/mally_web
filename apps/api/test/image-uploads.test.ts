/**
 * Secure image uploads (profile photos, payment proofs, asset documents): only real PNG / JPEG / WebP images,
 * recognised by their content, decoded and re-encoded into a fresh image without metadata; PDFs that could run
 * anything refused; limits on bytes, dimensions and pixels (decompression bombs refused from the header); stored
 * files served under server-chosen names with headers that stop sniffing, caching and running; access per account.
 */
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AVATAR_IMAGE, DOCUMENT_IMAGE, checkPdf, sanitizeImage, uploadHeaders } from '../src/lib/image-upload';
import { ValidationError } from '../src/lib/errors';
import { type TestContext, createTestContext, testPhone } from './helpers';

let photo: Buffer;
let png: Buffer;
let webp: Buffer;
beforeAll(async () => {
  const base = () => sharp({ create: { width: 40, height: 20, channels: 3, background: '#c33' } });
  // A phone photo: EXIF with the camera, the GPS position and "rotate 90°".
  photo = await base()
    .jpeg()
    .withMetadata({ orientation: 6 })
    .withExif({ IFD0: { Make: 'SecretCam', Model: 'Model-X', Copyright: 'owner@example.com' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '30/1 2/1 0/1' } })
    .toBuffer();
  png = await base().png().withMetadata().toBuffer();
  webp = await base().webp().toBuffer();
});

const refusedOn = async (p: Promise<unknown>, field: string) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ValidationError);
  expect(Object.keys((err as ValidationError & { fields: Record<string, string> }).fields)).toEqual([field]);
};

/** A PNG whose header announces width × height, with a tiny body: what a decompression bomb looks like to a server. */
function pngHeader(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])), chunk('IEND', Buffer.alloc(0))]);
}

describe('sanitizeImage: decoded and re-encoded into a fresh image', () => {
  it('a phone photo: EXIF (camera, GPS, owner) is gone, the orientation applied, the format kept', async () => {
    expect(photo.includes(Buffer.from('SecretCam'))).toBe(true);
    const out = await sanitizeImage(photo, 'image/jpeg', DOCUMENT_IMAGE, 'data');
    expect(out.type).toBe('image/jpeg');
    for (const secret of ['SecretCam', 'Model-X', 'owner@example.com', 'Exif']) expect(out.bytes.includes(Buffer.from(secret)), secret).toBe(false);
    const m = await sharp(out.bytes).metadata();
    expect(m).toMatchObject({ format: 'jpeg', width: 20, height: 40 });
    expect(m.exif).toBeUndefined();
    expect(m.orientation).toBeUndefined();
  });

  it('PNG and WebP are accepted and re-encoded in their own format; a photo is shrunk to the avatar size', async () => {
    expect((await sanitizeImage(png, 'image/png', DOCUMENT_IMAGE, 'data')).type).toBe('image/png');
    expect((await sanitizeImage(webp, 'image/webp', DOCUMENT_IMAGE, 'data')).type).toBe('image/webp');
    const big = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#123' } }).jpeg().toBuffer();
    expect(await sanitizeImage(big, 'image/jpeg', AVATAR_IMAGE, 'data')).toMatchObject({ width: 512, height: 256 });
  });

  it('a script or HTML hidden after a valid image (a polyglot) does not survive the re-encode', async () => {
    const polyglot = Buffer.concat([png, Buffer.from('<script>alert(document.cookie)</script><?php system($_GET["c"]); ?>')]);
    const out = await sanitizeImage(polyglot, 'image/png', DOCUMENT_IMAGE, 'data');
    expect(out.bytes.includes(Buffer.from('<script>'))).toBe(false);
    expect(out.bytes.includes(Buffer.from('<?php'))).toBe(false);
  });
});

describe('sanitizeImage: refused', () => {
  it('a spoofed type: the declared type must be what the content is (the extension and MIME type are never trusted)', async () => {
    await refusedOn(sanitizeImage(photo, 'image/png', DOCUMENT_IMAGE, 'data'), 'data');
    await refusedOn(sanitizeImage(png, 'image/jpeg', DOCUMENT_IMAGE, 'data'), 'data');
  });

  it('scripts, HTML, SVG and PDFs disguised as images', async () => {
    for (const fake of ['<?php system($_GET["c"]); ?>', '<html><script>alert(1)</script></html>', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', '%PDF-1.7\n%%EOF', 'GIF89a\x01\x00\x01\x00']) {
      await refusedOn(sanitizeImage(Buffer.from(fake, 'latin1'), 'image/png', DOCUMENT_IMAGE, 'data'), 'data');
    }
  });

  it('malformed or truncated images (the right signature, broken content)', async () => {
    await refusedOn(sanitizeImage(Buffer.concat([png.subarray(0, 8), Buffer.alloc(200, 0x41)]), 'image/png', DOCUMENT_IMAGE, 'data'), 'data');
    await refusedOn(sanitizeImage(photo.subarray(0, Math.floor(photo.length / 2)), 'image/jpeg', DOCUMENT_IMAGE, 'data'), 'data');
    await refusedOn(sanitizeImage(Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 garbage', 'latin1'), 'image/webp', DOCUMENT_IMAGE, 'data'), 'data');
  });

  it('a decompression bomb (a tiny file announcing 50,000 × 50,000 pixels) is refused from its header, quickly', async () => {
    const bomb = pngHeader(50_000, 50_000);
    expect(bomb.length).toBeLessThan(100);
    const started = Date.now();
    await refusedOn(sanitizeImage(bomb, 'image/png', DOCUMENT_IMAGE, 'data'), 'data');
    expect(Date.now() - started).toBeLessThan(2000);
    // Wider than allowed but few pixels, or within each side but too many pixels in all.
    await refusedOn(sanitizeImage(pngHeader(9000, 10), 'image/png', DOCUMENT_IMAGE, 'data'), 'data');
    await refusedOn(sanitizeImage(pngHeader(5000, 5000), 'image/png', AVATAR_IMAGE, 'data'), 'data');
  });
});

describe('PDF documents', () => {
  const pdf = (body: string) => Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Catalog ${body} >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  it('a PDF that only shows pages is accepted', () => {
    expect(() => checkPdf(pdf('/Pages 2 0 R'), 'data')).not.toThrow();
  });
  it('JavaScript, launch actions, embedded files and forms that submit are refused — also when the name is #-escaped', () => {
    for (const active of ['/OpenAction << /S /JavaScript /JS (app.alert(1)) >>', '/AA << /O << /S /Launch /F (cmd.exe) >> >>', '/Names << /EmbeddedFiles 3 0 R >>', '/AcroForm << /XFA 4 0 R >>', '/OpenAction << /S /Ja#76aScript >>']) {
      expect(() => checkPdf(pdf(active), 'data'), active).toThrow(ValidationError);
    }
  });
  it('a file with a PDF header but no end (truncated, or something else) is refused', () => {
    expect(() => checkPdf(Buffer.from('%PDF-1.7\n<html><script>alert(1)</script>'), 'data')).toThrow(ValidationError);
  });
});

describe('serving stored files', () => {
  it('never sniffed, cached or run; the name is the server’s, never the uploader’s', () => {
    const h = uploadHeaders('image/png', '../../etc/passwd"; x=<script>.png');
    expect(h).toMatchObject({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin' });
    expect(h['Content-Security-Policy']).toContain('sandbox');
    expect(h['Content-Security-Policy']).toContain("default-src 'none'");
    expect(h['Content-Disposition']).toBe('inline; filename=".._.._etc_passwd___x__script_.png"');
  });
});

describe('through the API', () => {
  let ctx: TestContext;
  afterEach(() => ctx?.close());

  it('profile photo: stored re-encoded without EXIF; a disguised script is refused and nothing is stored', async () => {
    ctx = await createTestContext();
    const put = await ctx.put('/api/account/avatar', { type: 'image/jpeg', data: photo.toString('base64') });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const stored = (await ctx.rawDb.query<{ image: Buffer; size: number }>('SELECT image, size FROM user_avatars')).rows[0]!;
    expect(Buffer.from(stored.image).includes(Buffer.from('SecretCam'))).toBe(false);
    expect(stored.size).toBe(Buffer.from(stored.image).length);
    const served = await ctx.inject({ method: 'GET', url: '/api/account/avatar' });
    expect(served.headers).toMatchObject({ 'content-type': 'image/jpeg', 'x-content-type-options': 'nosniff' });
    expect(served.headers['content-disposition']).toBe('inline; filename="avatar.jpg"');

    await ctx.del('/api/account/avatar');
    const evil = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('<script>alert(1)</script>')]);
    expect((await ctx.put('/api/account/avatar', { type: 'image/png', data: evil.toString('base64') })).status).toBe(400);
    expect((await ctx.rawDb.query('SELECT 1 FROM user_avatars')).rows).toEqual([]);
  });

  it('asset documents: re-encoded, named by the server on download, the uploaded name only a label (no folders); other accounts get nothing', async () => {
    ctx = await createTestContext();
    const asset = await ctx.post('/api/assets', { category: 'real_estate', subtype: 'apartment', name: 'شقة التجمع', currentValue: '3000000', purchasePrice: '3000000', purchaseDate: '2025-01-10', details: {} });
    expect(asset.status, JSON.stringify(asset.body)).toBe(201);
    const id = asset.body.data.asset.id as number;
    // A name with a NUL byte is refused outright; one with folders keeps only its last part, as a label.
    expect((await ctx.post(`/api/assets/${id}/documents`, { name: 'a\u0000.jpg', type: 'image/jpeg', data: photo.toString('base64') })).status).toBe(400);
    const up = await ctx.post(`/api/assets/${id}/documents`, { name: '..\\..\\windows/../../etc/passwd.jpg', type: 'image/jpeg', data: photo.toString('base64') });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const doc = up.body.data.documents[0];
    expect(doc.name).toBe('passwd.jpg');
    // A Windows-style path too.
    const win = await ctx.post(`/api/assets/${id}/documents`, { name: 'C:\\Users\\me\\receipt.jpg', type: 'image/jpeg', data: photo.toString('base64') });
    expect(win.body.data.documents.map((d: { name: string }) => d.name)).toContain('receipt.jpg');
    const file = await ctx.inject({ method: 'GET', url: `/api/assets/${id}/documents/${doc.id}` });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-disposition']).toBe(`inline; filename="asset-${id}-document-${doc.id}.jpg"`);
    expect(file.headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'; sandbox");
    expect(file.headers['cache-control']).toBe('no-store');
    expect(file.rawPayload.includes(Buffer.from('SecretCam'))).toBe(false);

    const other = await ctx.registerUser('docs.other@example.com', testPhone());
    expect((await ctx.request('GET', `/api/assets/${id}/documents/${doc.id}`, undefined, other.cookie)).status).toBe(404);
    expect((await ctx.request('DELETE', `/api/assets/${id}/documents/${doc.id}`, undefined, other.cookie)).status).toBe(404);

    // A spoofed type, a script named .png, and a PDF with JavaScript are all refused.
    expect((await ctx.post(`/api/assets/${id}/documents`, { name: 'x.png', type: 'image/png', data: photo.toString('base64') })).status).toBe(400);
    expect((await ctx.post(`/api/assets/${id}/documents`, { name: 'shell.png', type: 'image/png', data: Buffer.from('<?php system($_GET[1]); ?>').toString('base64') })).status).toBe(400);
    const jsPdf = Buffer.from('%PDF-1.7\n1 0 obj << /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >> endobj\n%%EOF\n');
    expect((await ctx.post(`/api/assets/${id}/documents`, { name: 'a.pdf', type: 'application/pdf', data: jsPdf.toString('base64') })).status).toBe(400);
    // Only the two accepted uploads (the folder-path name and the Windows path) are kept.
    expect((await ctx.get(`/api/assets/${id}/plan`)).body.data.documents).toHaveLength(2);
  });
});
