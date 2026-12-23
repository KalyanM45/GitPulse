"""Which country and state a GitHub profile's location means.

The location is free text ("Bangalore", "Hyderabad, Telangana", "Earth"). In order:

1. a country's flag or name wins;
2. then a US state code ("Austin, TX"; "Bangalore, IN" is India: the city says so);
3. then a state or province;
4. then a city. A name several countries share ("Hyderabad") goes to the largest,
   if it has at least CLEAR times the people of the next; otherwise nobody can
   tell ("Cambridge"), and the location counts for no country;
5. anything else ("Remote") has no place.

Names come from GeoNames (geonames.org, CC BY 4.0): scripts/build_places.py.
"""

import gzip
import re
import unicodedata
from functools import lru_cache
from pathlib import Path
from typing import NamedTuple

DATA = Path(__file__).resolve().parents[1] / "data" / "places.tsv.gz"

CLEAR = 2      # how much larger the largest namesake must be
IN_TEXT = 300_000  # a city found inside a longer phrase must be this large ("Nice weather")


class Place(NamedTuple):
    country: str | None = None       # ISO code
    country_name: str | None = None
    state: str | None = None         # GeoNames code, unique within the country
    state_name: str | None = None


NOWHERE = Place()

# Short and other names of countries (GeoNames has one name each).
_COUNTRIES = {
    "usa": "US", "u s a": "US", "u s": "US", "united states of america": "US", "america": "US", "uk": "GB", "u k": "GB",
    "england": "GB", "scotland": "GB", "wales": "GB", "northern ireland": "GB", "great britain": "GB", "britain": "GB",
    "korea": "KR", "republic of korea": "KR", "russia": "RU", "russian federation": "RU", "turkey": "TR", "turkiye": "TR",
    "netherlands": "NL", "holland": "NL", "nederland": "NL", "czech republic": "CZ", "czechia": "CZ", "uae": "AE",
    "deutschland": "DE", "germany": "DE", "brasil": "BR", "espana": "ES", "italia": "IT", "schweiz": "CH", "suisse": "CH",
    "osterreich": "AT", "norge": "NO", "sverige": "SE", "danmark": "DK", "suomi": "FI", "polska": "PL", "maroc": "MA",
    "viet nam": "VN", "bharat": "IN", "भरत": "IN", "中国": "CN", "中國": "CN", "日本": "JP", "대한민국": "KR", "한국": "KR",
    "россия": "RU", "台灣": "TW", "台湾": "TW", "prc": "CN", "p r china": "CN", "hksar": "HK",
}
# Common spellings and areas GeoNames doesn't list -> a name it does.
_SAME = {
    "gurgoan": "gurgaon", "banglore": "bengaluru", "bangaluru": "bengaluru", "bengalore": "bengaluru", "blr": "bengaluru",
    "hydrabad": "hyderabad", "hyderbad": "hyderabad", "keralam": "kerala", "tamilnadu": "tamil nadu", "bhubneswar": "bhubaneswar",
    "vizag": "visakhapatnam", "uttarpradesh": "uttar pradesh", "andhrapradesh": "andhra pradesh", "westbengal": "west bengal",
    "delhi ncr": "delhi", "new delhi": "delhi", "sf": "san francisco", "bay area": "san francisco", "sf bay area": "san francisco",
    "san francisco bay area": "san francisco", "silicon valley": "san francisco", "nyc": "new york city", "new york": "new york city",
    "socal": "los angeles", "washington dc": "washington d c",
}
# Not places here, whatever a small town is called.
_NOT_PLACES = {"earth", "remote", "world", "worldwide", "home", "moon", "mars", "internet", "web", "cloud", "online",
               "everywhere", "anywhere", "nowhere", "universe", "global", "space", "localhost", "metaverse", "planet",
               "milky way", "europe", "asia", "africa", "south asia", "null", "void", "root", "here", "there"}
# Namesakes where the largest isn't the one people mean without saying more.
_CITY_OVERRIDE = {"barcelona": "ES", "valencia": None}

_US_STATES = set("AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND "
                 "OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC".split())
_FLAG = re.compile("[\U0001F1E6-\U0001F1FF]{2}")
_SPLIT = re.compile(r"[,/|;&()\[\]–—•·>+→]+|\s-\s|\sand\s", re.I)


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s.lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^\w ]", " ", unicodedata.normalize("NFC", s)).split())


@lru_cache(maxsize=1)
def _names():
    countries, labels = {}, {}
    states: dict[str, list[tuple[str, str]]] = {}
    state_labels: dict[tuple[str, str], str] = {}
    cities: dict[str, list[tuple[int, str, str]]] = {}
    alts: dict[str, list[tuple[int, str, str]]] = {}
    for line in gzip.decompress(DATA.read_bytes()).decode("utf-8").split("\n"):
        kind, name, cc, state, pop, label = line.split("\t")
        if kind == "country":
            countries[name] = cc
            labels[cc] = label
        elif kind == "state":
            states.setdefault(name, []).append((cc, state))
            state_labels[cc, state] = label
        else:
            (cities if kind == "city" else alts).setdefault(name, []).append((int(pop), cc, state))
    for name, found in alts.items():  # a city's own name beats another's nickname
        cities.setdefault(name, found)
    for found in cities.values():
        found.sort(reverse=True)
    countries |= {norm(k): v for k, v in _COUNTRIES.items()}
    return countries, labels, states, state_labels, cities


def _place(cc: str, state: str | None = None) -> Place:
    _, labels, _, state_labels, _ = _names()
    name = state_labels.get((cc, state)) if state else None
    return Place(cc, labels.get(cc, cc), state if name else None, name)


def search_names(cc: str, state: str | None = None, cities: int = 15) -> list[str]:
    """What people there write as their location: the state's (or country's) name,
    then its largest cities, without those better known somewhere else, and their
    other common spellings. For GitHub's location search."""
    _, labels, _, state_labels, known = _names()
    found = []
    for line in gzip.decompress(DATA.read_bytes()).decode("utf-8").split("\n"):
        kind, name, c, st, pop, _ = line.split("\t")
        if kind == "city" and c == cc and state in (None, st) and known[name][0][1:] == (c, st):
            found.append((int(pop), name))
    names = [n for _, n in sorted(found, reverse=True)[:cities]]
    names += [other for other, name in _SAME.items() if name in names]
    label = state_labels.get((cc, state)) if state else labels.get(cc)
    return list(dict.fromkeys(([label] if label else []) + names))


def _hits(text: str):
    """Countries, states and cities named in the text, each phrase read once,
    longest first ("New Jersey" is not Jersey)."""
    countries, _, states, _, cities = _names()
    found_c, found_s, found_t = [], [], []
    for part in _SPLIT.split(text):
        words = norm(part).split()
        i = 0
        while i < len(words):
            for n in range(min(5, len(words) - i), 0, -1):
                name = " ".join(words[i:i + n])
                name = _SAME.get(name, name)
                whole = n == len(words)
                if name in _NOT_PLACES:
                    break
                c, s, t = countries.get(name), states.get(name), cities.get(name)
                if t and not whole and t[0][0] < IN_TEXT:
                    t = None
                if c or s or t:
                    if c:
                        found_c.append((c, name))
                    if s:
                        found_s.append(s)
                    if t:
                        found_t.append((name, t))
                    break
            i += n
    return found_c, found_s, found_t


def _state_in(cc: str, found_s, found_t) -> str | None:
    for s in found_s:
        for c, state in s:
            if c == cc:
                return state
    for _, t in found_t:
        for _, c, state in t:
            if c == cc:
                return state
    return None


@lru_cache(maxsize=50_000)
def place(location: str | None) -> Place:
    text = (location or "").strip()[:200]
    if not text:
        return NOWHERE
    _, labels, _, state_labels, _ = _names()
    found_c, found_s, found_t = _hits(text)

    flags = ["".join(chr(ord(ch) - 0x1F1E6 + 65) for ch in f) for f in _FLAG.findall(text)]
    flags = [f for f in flags if f in labels]
    codes = [w for w in re.findall(r"\b[A-Z]{2}\b", text)]
    code = codes[-1] if codes else None
    us_code = code if code in _US_STATES else None

    # Georgia the state, not the country, when anything else says US.
    if any(name == "georgia" for _, name in found_c):
        us = us_code or any(c == "US" for c, _ in found_c) or any(
            c == "US" and st == "GA" for _, t in found_t for _, c, st in t)
        if us:
            found_c = [(c, n) for c, n in found_c if n != "georgia"] or [("US", "georgia")]

    if found_c or flags:
        cc = found_c[0][0] if found_c else flags[0]
        state = _state_in(cc, found_s, found_t)
        if cc == "US" and us_code:
            state = us_code
        return _place(cc, state)

    if code:
        places = [(c, st) for _, t in found_t for _, c, st in t]
        if us_code and ("US", us_code) in places:
            return _place("US", us_code)
        for c, st in places:
            if c == code:  # "Bangalore, IN", "Toronto, CA"
                return _place(c, st)
        if us_code and len(norm(text).split()) > 1 and not found_s and norm(text).split()[-1] == us_code.lower():
            return _place("US", us_code)
        if text in ("US", "UK", "CN", "JP", "TW", "HK"):
            return _place("GB" if text == "UK" else text)

    # A state narrows its city down ("Hyderabad, Sindh"), and stands alone when
    # one country has it.
    for s in found_s:
        for _, t in found_t:
            for _, c, st in t:
                if (c, st) in s:
                    return _place(c, st)
    for s in found_s:
        if len({c for c, _ in s}) == 1:
            return _place(*s[0])

    for name, t in found_t:
        if name in _CITY_OVERRIDE:
            t = [x for x in t if x[1] == _CITY_OVERRIDE[name]]
            if not t:
                continue
        rival = next((pop for pop, c, _ in t if c != t[0][1]), 0)
        if t[0][0] >= CLEAR * rival:
            return _place(t[0][1], t[0][2])
    return NOWHERE
