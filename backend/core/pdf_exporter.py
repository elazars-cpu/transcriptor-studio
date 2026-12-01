from __future__ import annotations

import logging
import shutil
import subprocess
from pathlib import Path
from typing import List

logger = logging.getLogger(__name__)


def _render_verovio_svgs(musicxml_str: str) -> List[str]:
    """Render MusicXML into publication-grade SMuFL vector SVG pages via Verovio."""
    import verovio

    tk = verovio.toolkit()
    tk.setOptions(
        {
            "pageHeight": 2970,
            "pageWidth": 2100,
            "pageMarginTop": 110,
            "pageMarginBottom": 110,
            "pageMarginLeft": 110,
            "pageMarginRight": 110,
            "scale": 38,
            "adjustPageHeight": False,
            "footer": "auto",
            "header": "auto",
            "font": "Leipzig",
            "breaks": "auto",
        }
    )
    tk.loadData(musicxml_str)
    page_count = max(1, tk.getPageCount())
    svgs: List[str] = []
    for page_num in range(1, page_count + 1):
        svgs.append(tk.renderToSVG(page_num))
    return svgs


def render_musicxml_to_pdf(musicxml_path: Path, output_pdf_path: Path) -> Path:
    """
    Convert MusicXML to crisp vector A4 PDF.
    Uses MuseScore CLI if present, otherwise built-in Verovio SMuFL SVG -> PyMuPDF vector PDF.
    """
    output_pdf_path.parent.mkdir(parents=True, exist_ok=True)

    # Optional priority: MuseScore CLI if user has it installed
    mscore_bin = shutil.which("mscore") or shutil.which("MuseScore4") or shutil.which("MuseScore3")
    if mscore_bin:
        try:
            proc = subprocess.run(
                [mscore_bin, "-o", str(output_pdf_path), str(musicxml_path)],
                capture_output=True,
                text=True,
                timeout=45,
            )
            if proc.returncode == 0 and output_pdf_path.exists() and output_pdf_path.stat().st_size > 500:
                return output_pdf_path
        except Exception as exc:
            logger.warning("MuseScore CLI export failed (%s); falling back to Verovio vector PDF.", exc)

    # Built-in 100% self-contained Vector SVG -> PDF engraving via Verovio + PyMuPDF
    import pymupdf

    xml_str = musicxml_path.read_text(encoding="utf-8")
    svg_pages = _render_verovio_svgs(xml_str)

    merged_doc = pymupdf.open()
    for svg_str in svg_pages:
        svg_bytes = svg_str.encode("utf-8")
        svg_doc = pymupdf.open("svg", svg_bytes)
        pdf_bytes = svg_doc.convert_to_pdf()
        page_pdf = pymupdf.open("pdf", pdf_bytes)
        merged_doc.insert_pdf(page_pdf)
        page_pdf.close()
        svg_doc.close()

    merged_doc.save(str(output_pdf_path), garbage=3, deflate=True)
    merged_doc.close()
    return output_pdf_path
