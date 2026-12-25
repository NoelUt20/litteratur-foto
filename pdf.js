// Builds a PDF with one JPEG per page, on the phone itself.
export function makePdf(photos) {
  const enc = new TextEncoder(), parts = [], offsets = [];
  let size = 0;
  const put = (x) => { const b = typeof x === "string" ? enc.encode(x) : new Uint8Array(x); parts.push(b); size += b.length; };
  const obj = (n, ...body) => { offsets[n] = size; put(`${n} 0 obj\n`); body.forEach(put); put("\nendobj\n"); };
  put("%PDF-1.4\n");
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Count ${photos.length} /Kids [${photos.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] >>`);
  photos.forEach(({ w, h, buffer }, i) => {
    const n = 3 + i * 3, s = 842 / Math.max(w, h), W = (w * s).toFixed(1), H = (h * s).toFixed(1);
    const draw = `q ${W} 0 0 ${H} 0 0 cm /I Do Q`;
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${n + 1} 0 R /Resources << /XObject << /I ${n + 2} 0 R >> >> >>`);
    obj(n + 1, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    obj(n + 2, `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${buffer.byteLength} >>\nstream\n`, buffer, "\nendstream");
  });
  const start = size, total = 3 + photos.length * 3;
  put(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let n = 1; n < total; n++) put(`${String(offsets[n]).padStart(10, "0")} 00000 n \n`);
  put(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`);
  return new Blob(parts, { type: "application/pdf" });
}
