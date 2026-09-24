'use strict';
// A deterministic, self-contained PDF: two columns and a colored figure on page
// one; a graphic-only page two. No private books or external test downloads.
function pdfFixture(){
  const objects=[];
  const add=s=>{objects.push(s);return objects.length;};
  const stream=s=>'<< /Length '+Buffer.byteLength(s)+' >>\nstream\n'+s+'\nendstream';
  add('<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (app.launchURL\("https://pdf-leak.invalid/"\)) >> >>');
  add('<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>');
  add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>');
  add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << >> /Contents 7 0 R >>');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  add(stream('0.12 0.2 0.25 rg 40 700 520 55 re f\nBT /F1 25 Tf 1 1 1 rg 60 720 Td (ALONGSIDE FIELD NOTES) Tj ET\nBT /F1 14 Tf 0 0 0 rg 40 655 Td (LEFT COLUMN - ORIGINAL) Tj 0 -25 Td (Reading together, one page at a time.) Tj ET\nBT /F1 14 Tf 0 0 0 rg 325 655 Td (RIGHT COLUMN - EVIDENCE) Tj 0 -25 Td (A figure is more than extracted text.) Tj ET\n0.45 0.68 0.62 rg 80 340 170 200 re f\n0.77 0.56 0.42 rg 350 400 150 140 re f\nBT /F1 12 Tf 0 0 0 rg 40 40 Td (Printed page 27 / PDF file page 1) Tj ET'));
  add(stream('0.1 0.2 0.3 rg 30 30 540 740 re f\n0.7 0.3 0.2 rg 150 350 300 200 re f\n0.9 0.8 0.5 rg 200 150 200 100 re f'));
  const chunks=[Buffer.from('%PDF-1.7\n')],offsets=[0];let offset=chunks[0].length;
  objects.forEach((obj,i)=>{offsets.push(offset);const bytes=Buffer.from((i+1)+' 0 obj\n'+obj+'\nendobj\n');chunks.push(bytes);offset+=bytes.length;});
  chunks.push(Buffer.from('xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+offset+'\n%%EOF\n'));
  return Buffer.concat(chunks);
}
module.exports={pdfFixture};
