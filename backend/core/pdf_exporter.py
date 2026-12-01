from __future__ import annotations

import logging
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import List, Optional

logger = logging.getLogger(__name__)


def _find_headless_browser() -> Optional[str]:
    """Locate Microsoft Edge or Google Chrome for Skia native vector SVG -> PDF printing."""
    candidates = [
        shutil.which("msedge"),
        shutil.which("chrome"),
        shutil.which("google-chrome"),
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ]
    for c in candidates:
        if c and Path(c).exists():
            return str(c)
    return None


def _render_verovio_svgs(musicxml_str: str) -> List[str]:
    """Render MusicXML into publication-grade SMuFL vector SVG pages via Verovio."""
    import verovio

    tk = verovio.toolkit()
    tk.setOptions(
        {
            "pageHeight": 2970,
            "pageWidth": 2100,
            "pageMarginTop": 100,
            "pageMarginBottom": 100,
            "pageMarginLeft": 100,
            "pageMarginRight": 100,
            "scale": 38,
            "adjustPageHeight": False,
            "footer": "auto",
            "header": "auto",
            "font": "Leipzig",
            "breaks": "auto",
            "svgViewBox": True,
        }
    )
    tk.loadData(musicxml_str)
    page_count = max(1, tk.getPageCount())
    svgs: List[str] = []
    for page_num in range(1, page_count + 1):
        svgs.append(tk.renderToSVG(page_num))
    return svgs


def _render_svgs_via_chromium_pdf(svg_pages: List[str], output_pdf_path: Path) -> bool:
    """Use native Chromium/Edge Skia engine to print Verovio SMuFL SVGs to razor-sharp vector A4 PDF."""
    browser = _find_headless_browser()
    if not browser:
        return False

    pages_html = "\n".join(f'<div class="score-page">{svg}</div>' for svg in svg_pages)
    html_doc = f"""<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  @page {{
    size: A4 portrait;
    margin: 0;
  }}
  html, body {{
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #000000;
  }}
  .score-page {{
    width: 210mm;
    height: 297mm;
    page-break-after: always;
    break-after: page;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    background: #ffffff;
  }}
  .score-page:last-child {{
    page-break-after: auto;
    break-after: auto;
  }}
  .score-page > svg {{
    width: 100%;
    height: 100%;
    display: block;
    color: #000000;
    fill: #000000;
  }}
</style>
</head>
<body>
{pages_html}
</body>
</html>"""

    tmp_dir = Path(tempfile.mkdtemp(prefix="transcriptor_pdf_"))
    try:
        html_path = tmp_dir / "score.html"
        html_path.write_text(html_doc, encoding="utf-8")
        user_data = tmp_dir / "profile"
        cmd = [
            browser,
            "--headless=new",
            "--disable-gpu",
            "--no-sandbox",
            "--disable-extensions",
            "--no-pdf-header-footer",
            f"--user-data-dir={user_data}",
            f"--print-to-pdf={output_pdf_path.resolve()}",
            html_path.resolve().as_uri(),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=45)
        return proc.returncode == 0 and output_pdf_path.exists() and output_pdf_path.stat().st_size > 2000
    except Exception as exc:
        logger.warning("Chromium/Edge headless PDF render failed: %s", exc)
        return False
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def render_musicxml_to_pdf(musicxml_path: Path, output_pdf_path: Path) -> Path:
    """
    Convert MusicXML to crisp, inked, publication-grade vector A4 PDF.
    1. MuseScore CLI (if installed)
    2. Verovio SMuFL SVG -> Chromium/Edge Skia Vector PDF (100% crisp SMuFL glyphs, zero blank pages!)
    3. PyMuPDF SVG fallback with explicit black ink color
    """
    output_pdf_path.parent.mkdir(parents=True, exist_ok=True)

    # Priority 1: MuseScore CLI if installed
    mscore_bin = shutil.which("mscore") or shutil.which("MuseScore4") or shutil.which("MuseScore3")
    if mscore_bin:
        try:
            proc = subprocess.run(
                [mscore_bin, "-o", str(output_pdf_path), str(musicxml_path)],
                capture_output=True,
                text=True,
                timeout=45,
            )
            if proc.returncode == 0 and output_pdf_path.exists() and output_pdf_path.stat().st_size > 1000:
                return output_pdf_path
        except Exception as exc:
            logger.warning("MuseScore CLI export failed (%s); using Verovio vector PDF.", exc)

    xml_str = musicxml_path.read_text(encoding="utf-8")
    svg_pages = _render_verovio_svgs(xml_str)

    # Priority 2: Native Skia Vector PDF via Edge/Chrome headless (handles Verovio SMuFL <use> perfectly!)
    if _render_svgs_via_chromium_pdf(svg_pages, output_pdf_path):
        return output_pdf_path

    # Priority 3: PyMuPDF SVG fallback with explicit #000000 ink
    import pymupdf

    merged_doc = pymupdf.open()
    for svg_str in svg_pages:
        fixed_svg = svg_str.replace("currentColor", "#000000")
        svg_doc = pymupdf.open("svg", fixed_svg.encode("utf-8"))
        pdf_bytes = svg_doc.convert_to_pdf()
        page_pdf = pymupdf.open("pdf", pdf_bytes)
        merged_doc.insert_pdf(page_pdf)
        page_pdf.close()
        svg_doc.close()

    merged_doc.save(str(output_pdf_path), garbage=3, deflate=True)
    merged_doc.close()
    return output_pdf_path
