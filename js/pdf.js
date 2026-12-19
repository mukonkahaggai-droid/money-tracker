/* Money Tracker — a very small PDF writer, so PDF export works offline with no library.
   Makes A4 pages of text with Helvetica. Enough for a transaction report. */
(function (root) {
  'use strict';
  const W = 595, H = 842, M = 36;

  // Helvetica only knows Latin-1; swap the few characters we use that it lacks.
  function clean(s) {
    return String(s == null ? '' : s)
      .replace(/[—–]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/·/g, '-').replace(/…/g, '...')
      .replace(/[^\x20-\x7e\xa0-\xff]/g, '?')
      .replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  }
  // Rough width of Helvetica text, to cut long cells.
  const approxWidth = (s, size) => String(s).length * size * 0.5;
  function fit(s, width, size) {
    s = String(s == null ? '' : s);
    if (approxWidth(s, size) <= width) return s;
    const n = Math.max(1, Math.floor(width / (size * 0.5)) - 3);
    return s.slice(0, n) + '...';
  }

  /**
   * report({ title, subtitle, columns: [{ label, width, align }], rows: [[...]], footer: [[label, value]] })
   * Returns a Blob.
   */
  function report(opt) {
    const pages = [];
    let ops = [];
    let y = H - M;
    const size = 8.5, lead = 13;

    const text = (x, yy, s, sz, bold, align, width) => {
      let xx = x;
      if (align === 'right') xx = x + width - approxWidth(s, sz);
      ops.push('BT /' + (bold ? 'F2' : 'F1') + ' ' + sz + ' Tf ' + xx.toFixed(1) + ' ' + yy.toFixed(1) + ' Td (' + clean(s) + ') Tj ET');
    };
    const rule = (yy, grey) => ops.push((grey ? '0.75 G ' : '0.06 0.11 0.22 RG ') + '0.6 w ' + M + ' ' + yy + ' m ' + (W - M) + ' ' + yy + ' l S');
    const header = () => {
      let x = M;
      for (const c of opt.columns) { text(x, y, c.label, size, true, c.align, c.width); x += c.width; }
      y -= 5; rule(y); y -= lead;
    };
    const newPage = () => {
      if (ops.length) pages.push(ops);
      ops = []; y = H - M;
      ops.push('0.06 0.11 0.22 rg');
      text(M, y, opt.title, 15, true); y -= 18;
      if (opt.subtitle) { text(M, y, opt.subtitle, 9); y -= 20; } else y -= 8;
      header();
    };

    newPage();
    for (const r of opt.rows) {
      if (y < M + 30) newPage();
      let x = M;
      opt.columns.forEach((c, i) => {
        text(x, y, fit(r[i], c.width - 6, size), size, false, c.align, c.width - 4);
        x += c.width;
      });
      y -= 4; rule(y, true); y -= lead - 4;
    }
    if (opt.footer && opt.footer.length) {
      y -= 8;
      for (const [label, value] of opt.footer) {
        if (y < M + 20) newPage();
        text(M, y, label, 10, true); text(W - M - 200, y, value, 10, true, 'right', 200); y -= 15;
      }
    }
    pages.push(ops);

    // Page numbers
    pages.forEach((p, i) => {
      p.push('BT /F1 8 Tf ' + (W - M - 60) + ' ' + (M - 16) + ' Td (Page ' + (i + 1) + ' of ' + pages.length + ') Tj ET');
    });

    // Assemble the file
    const objs = [];
    const add = (s) => { objs.push(s); return objs.length; };
    const catalog = add(null), pagesObj = add(null);
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids = [];
    for (const p of pages) {
      const stream = p.join('\n');
      const c = add('<< /Length ' + latin1Length(stream) + ' >>\nstream\n' + stream + '\nendstream');
      kids.push(add('<< /Type /Page /Parent ' + pagesObj + ' 0 R /MediaBox [0 0 ' + W + ' ' + H + '] /Resources << /Font << /F1 ' + f1 + ' 0 R /F2 ' + f2 + ' 0 R >> >> /Contents ' + c + ' 0 R >>'));
    }
    objs[catalog - 1] = '<< /Type /Catalog /Pages ' + pagesObj + ' 0 R >>';
    objs[pagesObj - 1] = '<< /Type /Pages /Kids [' + kids.map((k) => k + ' 0 R').join(' ') + '] /Count ' + kids.length + ' >>';

    let out = '%PDF-1.4\n';
    const offsets = [];
    objs.forEach((o, i) => { offsets.push(latin1Length(out)); out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
    const xref = latin1Length(out);
    out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n' + offsets.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('');
    out += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root ' + catalog + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF';

    const bytes = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
    return new Blob([bytes], { type: 'application/pdf' });
  }
  const latin1Length = (s) => s.length; // every char is one byte after clean()

  root.PDF = { report };
})(window);
