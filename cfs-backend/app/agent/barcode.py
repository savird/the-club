"""Reading the PDF417 barcode on the back of a US or Canadian driver's license or state ID.

Licenses carry the holder's details twice: printed on the front and encoded in the barcode on the
back (the AAMVA standard). A real card's two copies agree; an edited photo or a cheap fake often
doesn't, because changing the printed text doesn't change the barcode. Decoding runs locally with
zxing-cpp, so it costs nothing per check. The image is used for this one request only.
"""
import io
import re
from datetime import date

import zxingcpp
from PIL import Image, ImageOps

# AAMVA element IDs we use (version 1 cards use DAA for the whole name).
FIELDS = {
    "DCS": "last", "DAC": "first", "DCT": "first",  # DCT: given names on older versions
    "DAD": "middle", "DAA": "full",
    "DBB": "dob", "DBA": "expires", "DAQ": "number", "DAJ": "state", "DCG": "country",
}


def decode(image_bytes: bytes) -> str | None:
    """Returns the raw text of the license barcode in the photo, or None if there isn't one."""
    photo = Image.open(io.BytesIO(image_bytes))
    img = (ImageOps.exif_transpose(photo) or photo).convert("L")
    for candidate in (img, ImageOps.autocontrast(img)):
        found = zxingcpp.read_barcodes(candidate, formats=zxingcpp.BarcodeFormat.PDF417, text_mode=zxingcpp.TextMode.Plain)
        for b in found:
            if "ANSI" in b.text or "AAMVA" in b.text or "DAQ" in b.text:
                return b.text
    return None


def _date(s: str | None, country: str | None) -> date | None:
    """US cards use MMDDCCYY, Canadian cards CCYYMMDD."""
    d = re.sub(r"\D", "", s or "")
    if len(d) != 8:
        return None
    # Without a country, a value starting 19 or 20 can only be a year: no month is that high.
    year_first = country == "CAN" or (country != "USA" and d[:2] in ("19", "20"))
    try:
        if year_first:
            return date(int(d[:4]), int(d[4:6]), int(d[6:]))
        return date(int(d[4:]), int(d[:2]), int(d[2:4]))
    except ValueError:
        return None


def parse(text: str) -> dict:
    """The name, date of birth, expiry and number from AAMVA barcode text."""
    raw: dict[str, str] = {}
    # Each element starts a line, except the first of a subfile, which follows the header and its
    # "DL"/"ID" type on the same line (e.g. "...ZA03190008DLDAQD0000...").
    for m in re.finditer(r"(?:^|[\n\r\x1e]|(?<=DL)|(?<=ID))(D[A-Z]{2})([^\n\r\x1e]*)", text):
        key = m[1]
        if key in FIELDS and FIELDS[key] not in raw:
            raw[FIELDS[key]] = m[2].strip()
    if "full" in raw and "last" not in raw:  # "LAST,FIRST,MIDDLE"
        parts = [p.strip() for p in re.split(r"[,$]", raw["full"]) if p.strip()]
        if parts:
            raw["last"], raw["first"] = parts[0], (parts[1] if len(parts) > 1 else "")
    first = (raw.get("first") or "").replace(",", " ").strip()
    name = " ".join(p for p in (first, raw.get("middle", ""), raw.get("last", "")) if p and p.upper() not in ("NONE", "UNAVL"))
    country = raw.get("country")
    return {
        "name": name or None,
        "dob": _date(raw.get("dob"), country),
        "expires": _date(raw.get("expires"), country),
        "number": raw.get("number") or None,
        "state": raw.get("state") or None,
    }
