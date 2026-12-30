"""Finding an address on the map, with Esri's public geocoder (the one the website uses; no key)."""
import json
import logging
import re
import urllib.parse
import urllib.request

log = logging.getLogger("val.geocode")
URL = "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates"


def find(line: str) -> list[float] | None:
    """[lng, lat] of a street address, or None when it isn't found for certain or the service doesn't answer."""
    q = urllib.parse.urlencode({"f": "json", "singleLine": line, "maxLocations": 1, "countryCode": "USA", "location": "-112.07,33.45", "outFields": "Postal"})
    try:
        with urllib.request.urlopen(f"{URL}?{q}", timeout=5) as r:
            c = next(iter(json.load(r).get("candidates") or []), None)
    except Exception as e:
        log.warning("geocoder: %s", type(e).__name__)
        return None
    if not c or c["score"] < 80:
        return None
    asked, got = re.search(r"\b(\d{5})(?:-\d{4})?\s*$", line), (c.get("attributes") or {}).get("Postal")
    if asked and got and asked[1] != got:
        return None
    return [round(c["location"]["x"], 6), round(c["location"]["y"], 6)]
