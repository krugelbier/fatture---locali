# Servizio di generazione PDF ufficiali per registri storici HACCP (solo Amministratore)
import io
import os
import json
import html
from datetime import datetime
from typing import List, Dict, Any, Tuple

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.enums import TA_LEFT, TA_CENTER, TA_RIGHT
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, HRFlowable, Image as RLImage
)
from reportlab.pdfgen import canvas

_BRAND_LOGO_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "static", "img", "logo-haccp-ok.png"
)


def _safe_text(val: Any) -> str:
    """Sanitizza testo per ReportLab Helvetica (WinAnsi/CP1252) preservando accenti italiani e simboli comuni."""
    if val is None:
        return ""
    s = str(val)
    # Normalizza alcuni caratteri tipografici
    replacements = {
        "\u2013": "-",   # en-dash
        "\u2014": "-",   # em-dash
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u2022": "-",
        "\u00a0": " ",
    }
    for k, v in replacements.items():
        s = s.replace(k, v)
    # Rimuove eventuali emoji o caratteri fuori cp1252 senza errori
    s = s.encode("cp1252", errors="ignore").decode("cp1252")
    return s.strip()


def _esc(val: Any) -> str:
    return html.escape(_safe_text(val))


def _fmt_date(d_str: Any) -> str:
    if not d_str:
        return "-"
    s = str(d_str).strip()
    if len(s) >= 10 and s[4] == "-" and s[7] == "-":
        return f"{s[8:10]}/{s[5:7]}/{s[0:4]}"
    return _safe_text(s)


def _fmt_datetime(d_str: Any, t_str: Any = None) -> str:
    if not d_str:
        return "-"
    d_fmt = _fmt_date(d_str)
    if t_str:
        t_clean = str(t_str).strip()[:5]
        return f"{d_fmt} {t_clean}"
    s = str(d_str).strip().replace("T", " ")
    if len(s) >= 16:
        return f"{_fmt_date(s[:10])} {s[11:16]}"
    return d_fmt


class _NumberedCanvas(canvas.Canvas):
    """Canvas personalizzato per inserire il numero di pagina 'Pagina X di Y' e footer HACCP."""
    def __init__(self, *args, footer_left: str = "", **kwargs):
        super().__init__(*args, **kwargs)
        self._saved_page_states = []
        self._footer_left = _safe_text(footer_left)

    def showPage(self):
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        num_pages = len(self._saved_page_states)
        for state in self._saved_page_states:
            self.__dict__.update(state)
            self._draw_footer(num_pages)
            super().showPage()
        super().save()

    def _draw_footer(self, page_count: int):
        self.saveState()
        page_w, _ = A4
        self.setStrokeColor(colors.HexColor("#cbd5e1"))
        self.setLineWidth(0.5)
        self.line(14 * mm, 14 * mm, page_w - 14 * mm, 14 * mm)

        self.setFont("Helvetica", 7.5)
        self.setFillColor(colors.HexColor("#64748b"))
        self.drawString(14 * mm, 9.5 * mm, self._footer_left)
        self.drawRightString(
            page_w - 14 * mm,
            9.5 * mm,
            f"Pagina {self._pageNumber} di {page_count}"
        )
        self.restoreState()


def build_haccp_section_pdf(
    section_title: str,
    area_label: str,
    venue_info: Dict[str, Any],
    date_from: str,
    date_to: str,
    generated_by: str,
    headers: List[str],
    rows: List[List[Any]],
    col_widths_mm: List[float],
    summary_items: List[Tuple[str, str]],
    accent_hex: str = "#047857",
    subtitle_note: str = ""
) -> bytes:
    """
    Genera un documento PDF A4 professionale e pronto per stampa/controlli ASL
    per una singola sezione HACCP nell'intervallo di date richiesto.
    """
    buffer = io.BytesIO()
    page_w, _ = A4
    margin_lr = 14 * mm
    usable_w = page_w - 2 * margin_lr

    venue_name = _safe_text(venue_info.get("nome") or "Locale")
    venue_addr_parts = [
        _safe_text(venue_info.get("indirizzo") or ""),
        _safe_text(venue_info.get("cap") or ""),
        _safe_text(venue_info.get("comune") or ""),
    ]
    venue_addr = " - ".join([p for p in venue_addr_parts if p])
    footer_left = f"HACCP OK | Registro Autocontrollo | {venue_name} | {section_title}"

    doc = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        leftMargin=margin_lr,
        rightMargin=margin_lr,
        topMargin=14 * mm,
        bottomMargin=18 * mm,
        title=f"HACCP - {_safe_text(section_title)} ({venue_name})",
        author=_safe_text(generated_by),
    )

    styles = getSampleStyleSheet()
    accent = colors.HexColor(accent_hex)
    dark_slate = colors.HexColor("#0f172a")
    mid_slate = colors.HexColor("#475569")
    light_bg = colors.HexColor("#f8fafc")
    border_col = colors.HexColor("#cbd5e1")

    st_header_title = ParagraphStyle(
        "HaccpTitle",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=14,
        leading=17,
        textColor=colors.white,
    )
    st_header_sub = ParagraphStyle(
        "HaccpSub",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=8.5,
        leading=11.5,
        textColor=colors.HexColor("#e2e8f0"),
    )
    st_meta = ParagraphStyle(
        "HaccpMeta",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=8.5,
        leading=12,
        textColor=dark_slate,
    )
    st_th = ParagraphStyle(
        "HaccpTH",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=8,
        leading=10,
        textColor=colors.white,
    )
    st_td = ParagraphStyle(
        "HaccpTD",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=7.8,
        leading=10,
        textColor=dark_slate,
    )
    st_td_bold = ParagraphStyle(
        "HaccpTDBold",
        parent=st_td,
        fontName="Helvetica-Bold",
    )
    st_td_center = ParagraphStyle(
        "HaccpTDCenter",
        parent=st_td,
        alignment=TA_CENTER,
    )
    st_empty = ParagraphStyle(
        "HaccpEmpty",
        parent=styles["Normal"],
        fontName="Helvetica-Oblique",
        fontSize=9.5,
        leading=13,
        textColor=mid_slate,
        alignment=TA_CENTER,
    )
    st_sign = ParagraphStyle(
        "HaccpSign",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=8.5,
        leading=12,
        textColor=mid_slate,
    )

    story: List[Any] = []

    # 1. Banner intestazione ufficiale HACCP OK (Obsidian + Gold + Logo Suite)
    now_str = datetime.now().strftime("%d/%m/%Y %H:%M")
    obsidian_bg = colors.HexColor("#0B0C10")
    brand_gold = colors.HexColor("#F5C542")

    title_block = Paragraph(
        f"<font color='#F5C542'><b>HACCP</b></font> <font color='#00E043'><b>OK</b></font>"
        f" &nbsp;|&nbsp; {_esc(section_title.upper())}<br/>"
        f"<font size='8.5' color='#E2E8F0'><b>{_esc(area_label)}</b> &nbsp;&bull;&nbsp; {_esc(venue_name)}"
        + (f" ({_esc(venue_addr)})" if venue_addr else "")
        + "</font>",
        st_header_title,
    )

    if os.path.exists(_BRAND_LOGO_PATH):
        logo_flow = RLImage(_BRAND_LOGO_PATH, width=15 * mm, height=15 * mm)
        banner_table = Table(
            [[logo_flow, title_block]],
            colWidths=[19 * mm, usable_w - 19 * mm],
        )
        banner_table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), obsidian_bg),
            ("LINEBELOW", (0, 0), (-1, -1), 2.2, brand_gold),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (0, 0), 8),
            ("RIGHTPADDING", (0, 0), (0, 0), 4),
            ("LEFTPADDING", (1, 0), (1, 0), 4),
            ("RIGHTPADDING", (1, 0), (1, 0), 10),
            ("TOPPADDING", (0, 0), (-1, -1), 7),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
        ]))
    else:
        banner_table = Table(
            [[title_block]],
            colWidths=[usable_w],
        )
        banner_table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), obsidian_bg),
            ("LINEBELOW", (0, 0), (-1, -1), 2.2, brand_gold),
            ("LEFTPADDING", (0, 0), (-1, -1), 10),
            ("RIGHTPADDING", (0, 0), (-1, -1), 10),
            ("TOPPADDING", (0, 0), (-1, -1), 8),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ]))
    story.append(banner_table)
    story.append(Spacer(1, 4 * mm))

    # 2. Box metadati & riepilogo periodo
    period_label = f"Dal <b>{_fmt_date(date_from)}</b> al <b>{_fmt_date(date_to)}</b>"
    meta_left = Paragraph(
        f"<b>Periodo analizzato:</b> {period_label}<br/>"
        f"<b>Data esportazione:</b> {now_str} &nbsp;|&nbsp; <b>Esportato da:</b> {_esc(generated_by)}"
        + (f"<br/><font color='#475569'>{_esc(subtitle_note)}</font>" if subtitle_note else ""),
        st_meta,
    )

    summary_lines = [f"<b>{_esc(k)}:</b> {_esc(v)}" for k, v in summary_items]
    meta_right = Paragraph("<br/>".join(summary_lines), st_meta)

    meta_table = Table(
        [[meta_left, meta_right]],
        colWidths=[usable_w * 0.62, usable_w * 0.38],
    )
    meta_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), light_bg),
        ("BOX", (0, 0), (-1, -1), 0.7, border_col),
        ("LINEBEFORE", (1, 0), (1, 0), 0.5, border_col),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 8),
        ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(meta_table)
    story.append(Spacer(1, 5 * mm))

    # 3. Tabella registrazioni storiche
    if not rows:
        empty_box = Table(
            [[Paragraph(
                f"Nessuna registrazione presente per questa sezione nell'intervallo "
                f"{_fmt_date(date_from)} - {_fmt_date(date_to)}.",
                st_empty
            )]],
            colWidths=[usable_w],
        )
        empty_box.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f8fafc")),
            ("BOX", (0, 0), (-1, -1), 0.7, border_col),
            ("TOPPADDING", (0, 0), (-1, -1), 16),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 16),
        ]))
        story.append(empty_box)
    else:
        # Scala le larghezze colonne in mm per riempire esattamente usable_w
        total_mm = sum(col_widths_mm) or 1.0
        scaled_widths = [(w / total_mm) * usable_w for w in col_widths_mm]

        table_data = [[Paragraph(_esc(h), st_th) for h in headers]]

        for r in rows:
            row_cells = []
            for cell in r:
                if isinstance(cell, dict):
                    txt = _esc(cell.get("text", ""))
                    color_hex = cell.get("color")
                    bold = cell.get("bold", False)
                    align = cell.get("align", "left")
                    if color_hex:
                        txt = f"<font color='{color_hex}'>{txt}</font>"
                    if bold:
                        txt = f"<b>{txt}</b>"
                    st = st_td_center if align == "center" else (st_td_bold if bold else st_td)
                    row_cells.append(Paragraph(txt, st))
                else:
                    row_cells.append(Paragraph(_esc(cell), st_td))
            table_data.append(row_cells)

        data_table = Table(table_data, colWidths=scaled_widths, repeatRows=1)
        tbl_style = [
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#12141B")),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("LINEBELOW", (0, 0), (-1, 0), 1.2, brand_gold),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#cbd5e1")),
            ("LEFTPADDING", (0, 0), (-1, -1), 5),
            ("RIGHTPADDING", (0, 0), (-1, -1), 5),
            ("TOPPADDING", (0, 0), (-1, 0), 6),
            ("BOTTOMPADDING", (0, 0), (-1, 0), 6),
            ("TOPPADDING", (0, 1), (-1, -1), 4.5),
            ("BOTTOMPADDING", (0, 1), (-1, -1), 4.5),
        ]
        # Righe alternate per massima leggibilità in stampa
        for idx in range(1, len(table_data)):
            if idx % 2 == 0:
                tbl_style.append(("BACKGROUND", (0, idx), (-1, idx), colors.HexColor("#f8fafc")))

        data_table.setStyle(TableStyle(tbl_style))
        story.append(data_table)

    # 4. Spazio firma responsabile HACCP a fine documento
    story.append(Spacer(1, 8 * mm))
    story.append(HRFlowable(width="100%", thickness=0.5, color=border_col))
    story.append(Spacer(1, 3 * mm))
    sign_table = Table(
        [[
            Paragraph(
                "Documento di autocontrollo HACCP archiviabile e stampabile per controlli sanitari.",
                st_sign
            ),
            Paragraph(
                "<b>Firma Responsabile / OSA:</b> ___________________________",
                ParagraphStyle("SignR", parent=st_sign, alignment=TA_RIGHT)
            ),
        ]],
        colWidths=[usable_w * 0.52, usable_w * 0.48],
    )
    sign_table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
    ]))
    story.append(sign_table)

    doc.build(
        story,
        canvasmaker=lambda *args, **kwargs: _NumberedCanvas(
            *args, footer_left=footer_left, **kwargs
        ),
    )
    return buffer.getvalue()
