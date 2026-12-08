"""10-K / 20-F qualitative filing sections (BLOCK MICRO-06).

Reads a company's latest annual report straight from SEC EDGAR (``10-K`` for US filers, ``20-F`` for foreign private issuers) and
extracts four sections as structured, **verbatim** bullets:

    A. Item 1 (20-F: Item 4) Business + the Named Competitors from its Competition subsection
    B. Item 7 (20-F: Item 5) MD&A drivers and capital-allocation commentary
    C. Financial-statement footnotes: debt maturities, lease maturities, tax-rate drivers, contingencies, segment table
    D. Item 1A (20-F: Item 3.D) the structural risks the filing lists first

GROUNDING RULES
  * Everything shown is copied from the filing: sentences are cut out whole, tables are copied row by row. Nothing is generated,
    paraphrased, ranked by opinion, or filled from memory. A competitor chip exists only if that name is printed in the filing.
  * Every bullet carries a citation (form, filing date, section / note) and the filing URL.
  * A section that cannot be found is reported as ``{"status": "awaiting", "label": "Awaiting Filing Section"}``; never guessed.
  * No ratings, targets or recommendations anywhere in this module.

The raw HTML (5-25 MB) is parsed here and never ships to the browser; only the small JSON summary does.
"""
from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

from .company_precache import ARCHETYPES, PREDECESSORS, TICKERS_URL
from .sec_client import SecClient, SecError

ANNUAL_FORMS = ("10-K", "20-F")
AWAITING = "Awaiting Filing Section"
SUBMISSIONS_URL = "https://data.sec.gov/submissions/CIK{cik:010d}.json"
ARCHIVE_URL = "https://www.sec.gov/Archives/edgar/data/{cik}/{acc}/{doc}"
INDEX_URL = "https://www.sec.gov/Archives/edgar/data/{cik}/{acc}/"
CACHE_FILE = "data/filing_qualitative_{ticker}.json"
MAX_BULLET = 380
SCHEMA = 1
PARSER_VERSION = 6        # bump when extraction improves: every cached filing is re-parsed on the next refresh


def filing_file(ticker: str) -> str:
    return CACHE_FILE.format(ticker=ticker.upper())


class FilingError(RuntimeError):
    """The filing could not be located or read. Callers turn this into an `awaiting` result; nothing is substituted."""


# ---- HTML -> blocks -----------------------------------------------------------------------------------------------------------------
@dataclass
class Block:
    text: str
    kind: str = "p"          # "p" paragraph / heading, "row" table row (cells joined with " | ")
    emph: float = 0.0        # share of the characters that are bold / italic / underlined
    lead: str = ""           # an emphasised run at the very start of a mostly-plain paragraph ("Economic conditions. The demand ...")


_BLOCK_TAGS = {"p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "ul", "ol", "br", "section", "article", "center", "blockquote", "pre", "hr", "dl", "dt", "dd", "caption"}
_SKIP_TAGS = {"script", "style", "head", "title", "meta", "link", "ix:header"}
_JUNK_CELL = {"$", ")", "%", "(", "—", "–"}


def _flags(el: Any) -> tuple[bool, bool]:
    """(emphasised, hidden) for one element, from its tag and inline style."""
    s = (el.get("style") or "").lower().replace(" ", "")
    emph = el.tag in ("b", "strong", "i", "em", "u") or "font-weight:bold" in s or re.search(r"font-weight:[6-9]00", s) is not None \
        or "font-style:italic" in s or "text-decoration:underline" in s or "text-decoration-line:underline" in s
    return bool(emph), "display:none" in s


def html_to_blocks(raw: bytes | str) -> list[Block]:
    """Flatten a filing's (inline-XBRL) HTML into paragraph and table-row blocks. Hidden XBRL headers, scripts and styles are dropped."""
    from lxml import html as lxml_html   # imported late: the API module stays importable without the parser installed

    if isinstance(raw, bytes):                       # decode ourselves: a filing without a charset tag would otherwise be read as Latin-1 (curly quotes -> mojibake)
        try:
            raw = raw.decode("utf-8")
        except UnicodeDecodeError:
            raw = raw.decode("cp1252", errors="replace")
    root = lxml_html.fromstring(re.sub(r"^\s*<\?xml[^>]*\?>", "", raw))
    out: list[Block] = []
    cur: dict[str, Any] = {"t": [], "n": 0, "f": 0, "lead": "", "lead_open": True}

    def flush() -> None:
        txt = re.sub(r"\s+", " ", "".join(cur["t"]).replace("\xa0", " ")).strip()
        if txt:
            out.append(Block(txt, "p", cur["f"] / max(cur["n"], 1), cur["lead"].strip() if cur["lead"].strip() != txt else ""))
        cur.update(t=[], n=0, f=0, lead="", lead_open=True)

    def emit(text: str, emph: bool) -> None:
        if not text:
            return
        cur["t"].append(text)
        k = len(text.strip())
        cur["n"] += k
        if emph:
            cur["f"] += k
        if cur["lead_open"]:
            if emph or not text.strip():
                cur["lead"] += text
            else:
                cur["lead_open"] = False

    def walk(el: Any, emph: bool) -> None:
        tag = el.tag if isinstance(el.tag, str) else ""
        tag = tag.lower()
        if tag in _SKIP_TAGS or tag == "ix:header":
            if el.tail:
                emit(el.tail, emph)
            return
        e, hidden = _flags(el)
        if hidden:
            if el.tail:
                emit(el.tail, emph)
            return
        e = emph or e
        if tag == "table":
            flush()
            for tr in el.iter("tr"):
                cells = []
                for td in tr:
                    if isinstance(td.tag, str):
                        t = re.sub(r"\s+", " ", td.text_content().replace("\xa0", " ")).strip()
                        if t and t not in _JUNK_CELL:
                            cells.append(t)
                if cells:
                    out.append(Block(" | ".join(cells), "row", -1.0))
            if el.tail:
                emit(el.tail, emph)
            return
        block = tag in _BLOCK_TAGS
        if block:
            flush()
        if el.text:
            emit(el.text, e)
        for ch in el:
            walk(ch, e)
        if block:
            flush()
        if el.tail:
            emit(el.tail, emph)

    try:
        walk(root, False)
    except RecursionError as ex:  # a pathological nesting depth: report, never guess
        raise FilingError("filing HTML is nested too deeply to parse") from ex
    flush()
    return out


_PAGE_JUNK = re.compile(r"^(\d{1,3}|•|PART [IV]+|Item \d+[A-D]?(?:\s*,\s*\d+[A-D]?)*|Table of Contents|[ivx]+)$", re.I)
_HEADER_JUNK = re.compile(r"^(STRATEGIC REPORT \|.*|At a glance \|.*|Table of Contents \|.*|.*Annual Report 20\d\d \| \d+)$")
_END = re.compile(r"[.!?:;”\")\]]$")


def clean_blocks(blocks: Iterable[Block]) -> list[Block]:
    """Drop page headers / numbers and re-join paragraphs the layout broke into one block per printed line (20-F annual reports)."""
    out: list[Block] = []
    for b in blocks:
        if b.kind == "p" and _PAGE_JUNK.match(b.text):
            continue
        if _HEADER_JUNK.match(b.text):
            continue
        prev = out[-1] if out else None
        if (prev and b.kind == "p" and prev.kind == "p" and not _END.search(prev.text) and len(prev.text) < (260 if prev.emph >= 0.9 else 2500) and len(b.text) < 220 and not prev.text.isupper()
                and ((prev.emph >= 0.9) == (b.emph >= 0.9)) and not (prev.emph >= 0.9 and len(prev.text) < 40) and not re.match(r"^(item\s+\d|note\s+\d)", b.text, re.I)):
            out[-1] = Block(prev.text + " " + b.text, "p", (prev.emph * len(prev.text) + b.emph * len(b.text)) / (len(prev.text) + len(b.text)), prev.lead)
            continue
        out.append(b)
    return out


# ---- sentences ----------------------------------------------------------------------------------------------------------------------
_ABBR = re.compile(r"\b(U\.S|U\.K|Inc|Corp|Co|Ltd|No|Nos|vs|e\.g|i\.e|approx|St|Mr|Ms|Dr|Jr|Sr|Cos|N\.V|S\.A|L\.P|Dec|Jan|Feb|Mar|Apr|Aug|Sept|Sep|Oct|Nov)\.")


def sentences(text: str) -> list[str]:
    """Whole sentences, copied unchanged. Abbreviations such as U.S. and Inc. do not end a sentence."""
    t = _ABBR.sub(lambda m: m.group(0).replace(".", "․"), text)
    parts = re.split(r"(?<=[.!?])\s+(?=[“\"(\[]?[A-Z0-9])", t)
    return [p.replace("․", ".").strip() for p in parts if p.strip()]


def complete(s: str) -> bool:
    """A cut-out sentence must end like one; a line that stops at a comma or colon is the lead-in to a list and is skipped."""
    return bool(re.search(r"[.!?”\")]$", s.strip()))


def clip(s: str, n: int = MAX_BULLET) -> str:
    """Cut at a sentence or word boundary with an ellipsis; the cut text is still the filing's own words."""
    if len(s) <= n:
        return s
    cut = s[:n].rsplit(" ", 1)[0].rstrip(",;:")
    return cut + " …"


# ---- Item sections ------------------------------------------------------------------------------------------------------------------
_LONG_ITEM = re.compile(r"^item\s+\d{1,2}[A-D]?\s*[.:\-–—]?\s*(business|risk factors|management.s discussion and analysis|legal proceedings|information on the company|operating and financial review)", re.I)
_ITEM = re.compile(r"^item\s+(\d{1,2}[A-D]?)\s*[.:\-–—]?\s*([A-Za-z\[].*)$", re.I)


@dataclass
class Span:
    code: str
    lo: int          # first block AFTER the heading
    hi: int          # exclusive
    heading: str = ""

    def size(self, blocks: list[Block]) -> int:
        return sum(len(b.text) for b in blocks[self.lo:self.hi])


def split_items(blocks: list[Block]) -> dict[str, Span]:
    """Map item code ("1", "1A", "7", "3" ...) to its body. A table of contents lists every item too; the real section is the occurrence
    with the most text, so a contents row can never win."""
    cands: list[tuple[int, str, str]] = []
    for i, b in enumerate(blocks):
        txt = b.text
        if len(txt) > 160 and not (b.kind == "p" and _LONG_ITEM.match(txt)):
            continue
        if " | " in txt and re.search(r"\|\s*\d{1,3}$", txt):          # a contents-table row ends in a page number
            continue
        m = _ITEM.match(txt.replace(" | ", " "))
        if m and not m.group(2)[:1].islower():
            cands.append((i, m.group(1).upper(), m.group(2)))
    best: dict[str, Span] = {}
    for n, (i, code, title) in enumerate(cands):
        nxt = next((j for j, c2, _ in cands[n + 1:] if c2 != code), len(blocks))
        span = Span(code, i + 1, nxt, title)
        if code not in best or span.size(blocks) > best[code].size(blocks):
            best[code] = span
    return best


def _is_heading(b: Block, max_len: int = 110) -> bool:
    return b.kind == "p" and b.emph >= 0.9 and len(b.text) <= max_len and not b.text.endswith(".")


def find_headings(blocks: list[Block], lo: int, hi: int, pattern: str) -> list[int]:
    rx = re.compile(pattern, re.I)
    return [i for i in range(lo, min(hi, len(blocks))) if _is_heading(blocks[i]) and rx.search(blocks[i].text)]


def heading_end(blocks: list[Block], i: int, hi: int, max_blocks: int = 400) -> int:
    """End of the subsection that starts at heading `i`: the next heading, or the end of the enclosing span."""
    for j in range(i + 1, min(hi, len(blocks), i + max_blocks)):
        if _is_heading(blocks[j]) and not re.match(r"^(competit|continued)", blocks[j].text, re.I) and len(blocks[j].text) < 80:
            return j
    return min(hi, len(blocks), i + max_blocks)


def paragraphs(blocks: list[Block], lo: int, hi: int) -> list[str]:
    return [b.text for b in blocks[lo:hi] if b.kind == "p" and b.emph < 0.9 and len(b.text) > 40]


# ---- citations ----------------------------------------------------------------------------------------------------------------------
@dataclass
class Meta:
    ticker: str
    cik: int
    name: str
    form: str
    filed: str
    url: str
    ticker_names: dict[str, str] = field(default_factory=dict)   # normalized company name -> ticker (from SEC's own ticker list)

    def cite(self, section: str) -> dict:
        return {"form": self.form, "filed": self.filed, "section": section}


def _item_label(form: str, code: str) -> str:
    return f"Item {code}" if form == "10-K" else {"4": "Item 4", "5": "Item 5", "3": "Item 3.D"}.get(code, f"Item {code}")


def _awaiting(reason: str) -> dict:
    return {"status": "awaiting", "label": AWAITING, "reason": reason}


def _bullet(label: str, text: str, cite: dict) -> dict:
    return {"label": label, "text": clip(text), "cite": cite}


# ---- A. Business + competitors ------------------------------------------------------------------------------------------------------
_NOT_ENGINE = re.compile(r"\b(incorporated|employees?|headcount|diversity|human capital|trademark|available (?:free|on our)|website|forward-looking)\b", re.I)


# competitor name resolution ---------------------------------------------------------------------------------------------------------
_SUFFIX = re.compile(r"\b(inc|corp|corporation|co|company|ltd|limited|plc|holdings?|group|nv|n\.v|sa|ag|se|llc|lp|l\.p|the|class [a-c]|common stock|adr|ads)\b\.?", re.I)
# a handful of names that are written one way in filings and registered another way with the SEC; linking only, never adding a name
ALIASES = {"google": "GOOGL", "alphabet": "GOOGL", "meta": "META", "facebook": "META", "tsmc": "TSM", "amazon web services": "AMZN", "aws": "AMZN",
           "microsoft": "MSFT", "exxonmobil": "XOM"}


def normalize_name(name: str) -> str:
    s = name.lower().replace("&", " and ").replace(".com", "")
    s = re.sub(r"[^a-z0-9 ]+", " ", s)
    s = _SUFFIX.sub(" ", s)
    return re.sub(r"\s+", " ", s).strip()


def build_name_index(tickers_payload: dict) -> dict[str, str]:
    """normalized registrant name -> ticker, first listing wins (SEC's list is ordered by market size)."""
    idx: dict[str, str] = {}
    for r in tickers_payload.values():
        if isinstance(r, dict) and r.get("title") and r.get("ticker"):
            idx.setdefault(normalize_name(str(r["title"])), str(r["ticker"]).upper())
    return idx


_CAND = re.compile(r"(?<![\w’'])((?:[A-Z][A-Za-z0-9&.\-]*)(?:\s+(?:&|of|de|[A-Z][A-Za-z0-9&.\-]*)){0,3})")
_CUE = re.compile(r"\b(such as|including|include[sd]?|competitors? (?:are|include)|compete[sd]? (?:with|against)|competition from|rivals? (?:are|include))\b[:,]?\s*([^;]+)", re.I)
_STOP_FIRST = {"The", "Our", "We", "In", "As", "These", "This", "Some", "Many", "Other", "Certain", "Several", "Competitors", "Companies", "Windows", "Azure", "Office"}


def _strip_edges(s: str) -> str:
    s = re.sub(r"^(?:and|or|the)\s+", "", s.strip(), flags=re.I)
    return s.strip(" ,;:.“”\"'()")


def named_competitors(text_blocks: list[tuple[str, dict]], meta: Meta) -> list[dict]:
    """Named competitors from Competition text. A name counts when it (a) matches a company registered with the SEC (linked to its ticker), or
    (b) is printed in a cue list ("... such as A, B and C"). The sentence it came from is kept as evidence. Own name is never listed."""
    own = {normalize_name(meta.name), meta.ticker.lower()}
    found: dict[str, dict] = {}

    def add(name: str, evidence: str, cite: dict, tick: Optional[str]) -> None:
        key = normalize_name(name)
        if not key or key in own or len(key) < 3 or key in {"us", "usa", "eu", "ai", "it"}:
            return
        if tick and tick == meta.ticker:
            return
        if key not in found:
            found[key] = {"name": name, "ticker": tick, "evidence": clip(evidence.lstrip("•·▪◦-– ").strip(), 300), "cite": cite}

    for paragraph, cite in text_blocks:
        for sent in sentences(paragraph):
            has_comp = bool(re.search(r"compet|rival", sent, re.I))
            for m in _CAND.finditer(sent):
                cand = _strip_edges(m.group(1))
                if not cand or cand.split()[0] in _STOP_FIRST:
                    continue
                key = normalize_name(cand)
                tick = meta.ticker_names.get(key) or ALIASES.get(key)
                if tick and (has_comp or len(text_blocks) > 0):
                    add(cand, sent, cite, tick)
            for cue in (_CUE.finditer(sent) if has_comp else []):
                for piece in re.split(r",|;|\band\b|\bor\b", cue.group(2).split(";")[0]):
                    piece = _strip_edges(piece)
                    words = piece.split()
                    if 1 <= len(words) <= 4 and all(re.match(r"^[A-Z0-9][\w&.\-’']*$", w) for w in words) and words[0] not in _STOP_FIRST:
                        add(piece, sent, cite, meta.ticker_names.get(normalize_name(piece)) or ALIASES.get(normalize_name(piece)))
    return sorted(found.values(), key=lambda c: (c["ticker"] is None, c["name"].lower()))


def extract_competitors(blocks: list[Block], span: Optional[Span], meta: Meta, label: str) -> dict:
    if not span:
        return _awaiting("Item 1 / Item 4 not found, so no Competition subsection could be read")
    pieces: list[tuple[str, dict]] = []
    heads = find_headings(blocks, span.lo, span.hi, r"^(competition|competitors?|competitive (landscape|position|environment|conditions))\b")
    for h in heads:
        end = heading_end(blocks, h, span.hi, 80)
        for p in paragraphs(blocks, h + 1, end):
            pieces.append((p, meta.cite(f"{label} — {blocks[h].text.title() if blocks[h].text.isupper() else blocks[h].text}")))
    if not pieces:    # no subsection: only the paragraphs of the business section that talk about competition
        for p in paragraphs(blocks, span.lo, span.hi):
            if re.search(r"\bcompet", p, re.I):
                pieces.append((p, meta.cite(f"{label} — business description (competition passages)")))
    if not pieces:
        return _awaiting("the filing's business section has no competition passage")
    items = named_competitors(pieces, meta)
    if not items:
        first = next((s for p, _ in pieces for s in sentences(p) if re.search(r"compet", s, re.I)), None)
        return {"status": "none", "label": "No named competitors in this filing's competition text",
                "note": clip(first, 300) if first else None, "cite": pieces[0][1], "items": []}
    return {"status": "ok", "items": items}


# ---- B. MD&A ------------------------------------------------------------------------------------------------------------------------
_BOILER = re.compile(r"(forward-looking|this (?:report|annual report) (?:contains|includes)|should be read in conjunction|refer to note|see note|critical accounting|not be indicative|non-gaap measure|dividends? received)", re.I)
_DRIVER_WORDS = re.compile(r"\b(driven by|due to|primarily|mainly|resulted from|reflecting|reflects|attributable|offset)\b", re.I)


# ---- structured breakdown of Item 1 and MD&A (BLOCK MICRO-07) -----------------------------------------------------------------------
NOT_BROKEN_OUT = "Not explicitly broken out in filing"
_NOISE = re.compile(r"(forward-looking|table of contents|see item \d|refer to (?:note|item|part)|incorporated by reference|www\.|\.com\b|@|exhibit \d|non-gaap|should be read in conjunction|"
                    r"this (?:annual )?report (?:contains|includes)|human capital|employees? (?:as of|were)|headcount|\bI (?:believe|am|have|think|am proud)\b|\bmy (?:colleagues|team)\b|local communities|significant judgment|workplace programs|talent management|compensation, benefits|additional information|(?:is|are) (?:contained|included|set forth|described|discussed) in|part ii, item)", re.I)
_SKIP_BUSINESS_HEADS = re.compile(r"executive officers|in their world|government regulations?|available information|human capital|employees|sustainability|properties|legal proceedings|information about our|corporate information|seasonality", re.I)
_SKIP_HEADS = re.compile(r"critical accounting|recent accounting|new accounting|accounting pronouncements|accounting policies|quantitative and qualitative|forward-looking|non-gaap", re.I)


@dataclass
class Sent:
    text: str
    heading: str       # nearest heading above the sentence, used for the citation and as a relevance hint
    order: int


@dataclass(frozen=True)
class Rule:
    id: str
    title: str
    kw: re.Pattern            # words that make a sentence relevant to this subsection
    heads: re.Pattern         # headings that make a sentence more likely to belong to it
    need: Optional[re.Pattern] = None   # at least one of these must be present
    avoid: Optional[re.Pattern] = None  # belongs elsewhere (scored down)
    avoid_w: int = 2
    boost: tuple = ()                    # extra (pattern, weight) pairs


def harvest(blocks: list[Block], lo: int, hi: int, max_blocks: int = 1500, skip_heads: Optional[re.Pattern] = None) -> list[Sent]:
    """Every complete body sentence in blocks[lo:hi], copied unchanged, each tagged with the heading it sits under."""
    out: list[Sent] = []
    heading = ""
    for i in range(lo, min(hi, len(blocks), lo + max_blocks)):
        b = blocks[i]
        if b.kind != "p":
            continue
        if _is_heading(b, 80):
            t = b.text.title() if b.text.isupper() else b.text
            if not re.match(r"^(management.s discussion and analysis.*|item \d.*|part [iv]+|general|overview)$", t, re.I) or t.lower() in ("overview", "general"):
                heading = t
            continue
        if b.emph >= 0.9 or len(b.text) < 45 or (skip_heads and skip_heads.search(heading)):
            continue
        for sent in sentences(b.text):
            if 55 <= len(sent) <= 900 and complete(sent) and re.match(r"[A-Z0-9“\"(]", sent) and not _NOISE.search(sent):
                out.append(Sent(sent, heading, len(out)))
    return out


def _score(s: Sent, r: Rule) -> int:
    if r.need and not r.need.search(s.text):
        return 0
    hits = {m.group(0).lower() for m in r.kw.finditer(s.text)}
    if not hits:
        return 0
    sc = min(len(hits), 3) + (2 if r.heads.search(s.heading) else 0)
    sc += sum(w for rx, w in r.boost if rx.search(s.text))
    if r.avoid and r.avoid.search(s.text):
        sc -= r.avoid_w
    return sc


def classify(sents: list[Sent], rules: list[Rule], per: int = 3, floor: int = 2) -> dict[str, list[tuple[int, Sent]]]:
    """Give each sentence to the one subsection it fits best (first rule wins ties), then keep the `per` strongest per subsection in document order."""
    buckets: dict[str, list[tuple[int, Sent]]] = {r.id: [] for r in rules}
    for s in sents:
        scored = [(_score(s, r), -k, r.id) for k, r in enumerate(rules)]
        best = max(scored)
        if best[0] >= floor:
            buckets[best[2]].append((best[0], s))
    used = {id(s) for items in buckets.values() for _, s in sorted(items, key=lambda t: (-t[0], t[1].order))[:per]}
    for r in rules:                                             # an under-filled subsection takes the best sentence nobody else kept
        if len(buckets[r.id]) < per:
            spare = sorted(((_score(s, r), s) for s in sents if id(s) not in used and all(id(s) != id(x) for _, x in buckets[r.id])), key=lambda t: (-t[0], t[1].order))
            for sc, s in spare:
                if sc >= (1 if not buckets[r.id] else floor + 1) and len(buckets[r.id]) < per:
                    buckets[r.id].append((sc, s))
                    used.add(id(s))
    out: dict[str, list[tuple[int, Sent]]] = {}
    for rid, items in buckets.items():
        seen: set[str] = set()
        picked: list[tuple[int, Sent]] = []
        for sc, s in sorted(items, key=lambda t: (-t[0], t[1].order)):
            key = re.sub(r"\W+", "", s.text.lower())[:90]
            if key in seen:
                continue
            seen.add(key)
            picked.append((sc, s))
            if len(picked) >= per:
                break
        out[rid] = sorted(picked, key=lambda t: t[1].order)
    return out


def structured(sents: list[Sent], rules: list[Rule], meta: Meta, label: str, per: int = 3) -> dict:
    picked = classify(sents, rules, per)
    subs = []
    for r in rules:
        bullets = [{"label": s.heading[:48], "text": clip(s.text), "cite": meta.cite(f"{label} — {s.heading}" if s.heading and len(s.heading) < 70 else label)} for _, s in picked[r.id]]
        subs.append({"id": r.id, "title": r.title, "status": "ok", "bullets": bullets} if bullets else {"id": r.id, "title": r.title, "status": "absent", "label": NOT_BROKEN_OUT, "bullets": []})
    ok = [x for x in subs if x["status"] == "ok"]
    return {"status": "ok", "subsections": subs} if ok else _awaiting("no descriptive passages found in this section")


def _rx(p: str) -> re.Pattern:
    return re.compile(p, re.I)


_SEG = _rx(r"\b(?:(?:two|three|four|five|six|seven|our|its|reportable|operating|business|principal)\s+(?:reportable\s+|operating\s+|business\s+)?segments?|segments? (?:are|include|consist|comprise)|organized into)\b")
BUSINESS_RULES = [
    Rule("core", "Core Business Model & Products",
         _rx(r"\b(we (?:develop|design|offer|provide|manufacture|build|operate|create|deliver|make|are a)|our (?:products?|platforms?|portfolio|solutions?|mission|business|services?|technology) (?:include|consist|comprise|span|enable|are|is)|is a (?:leading|global)|product (?:lines?|offerings?)|platforms?|portfolio|segments?|foundry|semiconductors?|business model|principal business|business (?:involves|consists|comprises|activities)|engaged in|primarily (?:engaged|operate[sd]?))\b"),
         _rx(r"overview|general|what we offer|our business|business model|products|platform|solutions|who we are|mission|holistic|segment|how we|about"),
         boost=((_SEG, 3),)),
    Rule("revenue", "Revenue Engines & Monetization",
         _rx(r"\b(we (?:generate|derive|earn|recognize|monetize|sell|charge|price)|revenues? (?:is|are|was|were|comes?|from|generated|derived|primarily|consist)|subscriptions?|licens(?:e|ing) (?:fees?|revenues?|agreements?)|royalt\w+|advertis\w+|pricing|prices?|recurring|consumption|usage|transactional|sales? of|distribut\w+|volume|capacity|installed base|maintenance|service contracts?|per[- ](?:unit|seat|user)|upgrades?|ASP|wafer shipments?)\b"),
         _rx(r"revenue|monetiz|pricing|licens|how we (?:make|generate)|sales|business model|distribution|channels|foundry services|business overview"),
         boost=((_rx(r"\b(?:net )?revenues?\b.{0,80}\d+(?:\.\d+)?%|\d+(?:\.\d+)?%.{0,80}\b(?:net )?revenues?\b|principal source of (?:our )?revenue"), 1),),
         need=_rx(r"\b(revenues?|sales|sell\w*|sold|pricing|prices?|subscriptions?|licens\w+|royalt\w+|advertis\w+|fees?|monetiz\w+|ASP|shipments?|resellers?)\b")),
    Rule("customers", "Customers, End-Markets & Geography",
         _rx(r"\b(customers?|clients?|end[- ]markets?|10%|ten percent|more than 10|concentration|geograph\w+|regions?|international|outside (?:of )?the (?:u\.s\.|united states)|enterprise|consumers?|OEMs?|distributors?|channel partners?|hyperscalers?|governments?|industries|markets?|Asia|Europe|China|Taiwan|Korea|Japan|Americas)\b"),
         _rx(r"customers?|markets?|geograph|sales and distribution|marketplace|segments?|international|what.s happening|outlook"),
         need=_rx(r"\b(customers?|clients?|end[- ]markets?|10%|ten percent|geograph\w+|regions?|international|outside (?:of )?the (?:u\.s\.|united states)|enterprise|consumers?|OEMs?|distributors?|hyperscalers?|market)\b"),
         avoid=_rx(r"\b(compet\w+|patents?|intellectual property)\b")),
    Rule("moat", "Moat, R&D & Competitive Edge",
         _rx(r"\b(patents?|intellectual property|proprietary|trade secrets?|research and development|R&D|compet\w+|differentiat\w+|switching|ecosystem|scale|network effects?|barriers?|know-how|leadership|advantage|brand|moat)\b"),
         _rx(r"competit|intellectual property|research|technolog|innovation|patents?|edge|advantage"),
         need=_rx(r"\b(patents?|intellectual property|proprietary|trade secrets?|research and development|R&D|compet\w+|differentiat\w+|switching|ecosystem|know-how|leadership|advantage|moat|barriers?|scale)\b"),
         boost=((_rx(r"\bwe (?:compete|believe our)\b|\bour competitors?\b|\bcompet\w+"), 1),)),
]
MDNA_RULES = [
    Rule("topline", "Top-Line Revenue & Demand Drivers",
         _rx(r"\b(increase[sd]?|decrease[sd]?|grew|growth|declin\w+|higher|lower|due to|driven|primarily|mainly|resulted|reflecting|attributable|demand|volumes?|pricing|prices?|realizations?|mix|AI|cloud|nodes?|shipments?|bookings)\b"),
         _rx(r"revenue|net sales|results of operations|business results|segment|financial performance|market|demand|overview|highlights|business environment"),
         need=_rx(r"\b(revenues?|net sales|sales|demand|bookings|orders|shipments)\b"),
         avoid=_rx(r"\b(gross (?:margin|profit)|operating (?:margin|income)|cost of (?:revenue|sales)|operating expenses|cash flows?|dividends?|repurchase)\b"), avoid_w=5,
         boost=((_DRIVER_WORDS, 2), (_rx(r"\d"), 1), (_rx(r"\b(?:total|overall|consolidated) (?:net sales|revenues?)\b|\b(?:net sales|revenues?) (?:increased|decreased|grew|rose|declined)\b"), 2))),
    Rule("margin", "Margin & Cost Structure Shifts",
         _rx(r"\b(increase[sd]?|decrease[sd]?|higher|lower|driven|due to|primarily|mainly|impact\w*|reflect\w*|favorabl\w+|unfavorabl\w+|offset|investments?|improv\w+|compress\w+|expan\w+)\b"),
         _rx(r"margin|costs?|expenses|operating|gross|profit|research and development|earnings"),
         need=_rx(r"\b(gross (?:margin|profit)|operating (?:margin|income|profit)|cost of (?:revenue|sales)|operating expenses|research and development|R&D|energy costs?|input costs?|manufacturing costs?|yields?|depreciation|margins?|fab|wafer costs?)\b"),
         boost=((_DRIVER_WORDS, 2), (_rx(r"\d"), 1))),
    Rule("cash", "Cash Flow & Capital Allocation Priorities",
         _rx(r"\b(increase[sd]?|decrease[sd]?|expect\w*|plans?|priorit\w+|returned|paid|repurchased?|authoriz\w+|invest\w+|reduc\w+|totaled|used|generated|provided|dividends?|repay\w*|repurchases?|buybacks?|capital allocation)\b"),
         _rx(r"cash flow|liquidity|capital|resources|dividend|shareholder|financing|investing|capex"),
         need=_rx(r"\b(operating cash|cash (?:provided|generated|used|flows?)|free cash flow|capital expenditures?|capex|capital investments?|dividends?|repurchases?|buybacks?|repay\w*|debt (?:reduction|repayment)|returned to (?:shareholders|stockholders)|capital allocation|additions to property)\b"),
         avoid=_rx(r"\b(?:(?:revenue|net sales) (?:increased|decreased|grew)|sufficient|next (?:12|twelve) months|backlog|working capital|credit (?:facility|agreement)|commercial paper)\b"), avoid_w=3,
         boost=((_rx(r"\d"), 1),)),
    Rule("liquidity", "Liquidity & Near-Term Operational Focus",
         _rx(r"\b(sufficient|believe|expect\w*|backlog|commitments?|inventor\w+|credit (?:facility|agreement)|commercial paper|working capital|priorit\w+|focus\w*|outlook|next (?:12|twelve) months|fund|remaining performance obligations?|order book|liquidity|capital resources|financial strength|cash needs)\b"),
         _rx(r"liquidity|capital resources|outlook|backlog|operational|priorities|focus|trend|financing|resources"),
         need=_rx(r"\b(liquidity|cash and cash equivalents|working capital|backlog|remaining performance|order book|bookings|purchase commitments|credit facilit\w+|commercial paper|inventor\w+|sufficient|next (?:12|twelve) months|outlook|priorit\w+)\b")),
]


def find_chapter(blocks: list[Block], starts: str, ends: str, min_size: int = 3000, max_blocks: int = 1500) -> Optional[Span]:
    """Integrated annual reports (ASML) have named chapters instead of Items: from the first heading matching `starts` to the first later heading matching `ends`."""
    s_rx, e_rx = re.compile(starts, re.I), re.compile(ends, re.I)

    def is_head(b: Block) -> bool:                      # a bold heading line, or a lone table cell used as a heading (contents rows carry a page number, so have a "|")
        return _is_heading(b, 80) or (b.kind == "row" and " | " not in b.text and len(b.text) <= 80 and not b.text.endswith("."))

    start = next((i for i, b in enumerate(blocks) if is_head(b) and s_rx.search(b.text)), None)
    if start is None:
        return None
    end = next((j for j in range(start + 1, min(len(blocks), start + max_blocks)) if is_head(blocks[j]) and e_rx.search(blocks[j].text)), min(len(blocks), start + max_blocks))
    sp = Span("named", start + 1, end, blocks[start].text)
    return sp if sp.size(blocks) >= min_size else None


# 10-K filings that print their own section headings instead of "Item N." lines (McDonald's, Honeywell, Intel, Expedia ...)
CH10K_BUSINESS = (r"^(business|business summary|our business|business overview|company overview)$", r"^(risk factors|properties|legal proceedings|management.s discussion.*|unresolved staff comments)$")
CH10K_MDNA = (r"^management.s discussion and analysis.*$", r"^(quantitative and qualitative.*|risk factors|financial statements.*|consolidated (?:statements?|balance|financial).*|report of independent.*|controls and procedures)$")
CH10K_RISKS = (r"^risk factors$", r"^(unresolved staff comments|properties|cybersecurity|legal proceedings|management.s discussion.*|quantitative and qualitative.*)$")
CH_BUSINESS = (r"^(our mission|who we are|business overview|our holistic approach to lithography|our products and services|our marketplace|our business model|about us|company overview)$",
               r"^(dear stakeholder.*|message from our cfo|cfo (?:message|review)|financial performance( kpis| review)?|operating and financial review.*)$")
CH_MDNA = (r"^(dear stakeholder.*|message from our cfo|cfo (?:message|review)|financial performance( kpis| review)?|operating and financial review.*|management.s discussion.*)$",
           r"^(how we manage risk|understanding .* risk management.*|risk factors|corporate governance|risk and security|2\. corporate governance)$")


def extract_business(blocks: list[Block], span: Optional[Span], meta: Meta, label: str) -> dict:
    """Item 1 (20-F: Item 4, or the business chapters of an integrated report) split into four cited subsections."""
    if not span or span.size(blocks) < 400:
        return _awaiting("Item 1 / Item 4 business section not found in this filing")
    return structured(harvest(blocks, span.lo, span.hi, skip_heads=_SKIP_BUSINESS_HEADS), BUSINESS_RULES, meta, label)


def extract_mdna(blocks: list[Block], span: Optional[Span], meta: Meta, label: str, alt: Optional[Span] = None) -> dict:
    """Item 7 / Item 5 split into four cited subsections: demand drivers, margin and cost shifts, cash-flow priorities, liquidity and near-term focus."""
    sp = span if span and span.size(blocks) >= 1500 else alt          # 10-K Items that only point to a "Financial Section" use the section named in the pointer
    if not sp or sp.size(blocks) < 1500:
        return _awaiting("MD&A section not found in this filing")
    return structured(harvest(blocks, sp.lo, sp.hi, skip_heads=_SKIP_HEADS), MDNA_RULES, meta, label)


def find_named_mdna(blocks: list[Block], start: int = 0) -> Optional[Span]:
    """10-K filings such as ExxonMobil's put Items 7 / 8 in a "Financial Section" after the exhibits: find the MD&A heading that has the most text."""
    best: Optional[Span] = None
    for i in find_headings(blocks, start, len(blocks), r"^management.s discussion and analysis of financial condition and results of operations$"):
        end = next((j for j in range(i + 1, len(blocks)) if _is_heading(blocks[j]) and re.match(r"^(management.s report on internal control|report of independent|consolidated statement|quantitative and qualitative)", blocks[j].text, re.I)), len(blocks))
        sp = Span("7*", i + 1, end, blocks[i].text)
        if not best or sp.size(blocks) > best.size(blocks):
            best = sp
    return best


# ---- C. footnotes -------------------------------------------------------------------------------------------------------------------
_YEAR_ROW = re.compile(r"^(?:(?:fiscal\s+|year\s+|years?\s+ending[^|]{0,30}?)?(20\d\d)(?:\s+(?:and\s+)?(?:beyond|thereafter|later))?|thereafter|later years|beyond)$", re.I)
_NUM = re.compile(r"^\(?-?\$?\s*[\d,]+(?:\.\d+)?\)?$")


def _row_values(text: str) -> tuple[str, list[str]]:
    cells = [c.strip() for c in text.split(" | ")]
    return cells[0], [c for c in cells[1:] if _NUM.match(c.replace(" ", ""))]


def _note_heading(blocks: list[Block], i: int) -> Optional[str]:
    for j in range(i, max(i - 160, 0), -1):
        t = blocks[j].text
        if blocks[j].kind == "p" and re.match(r"^note\s*\d+\s*[—–:\-.]\s*\S", t, re.I) and len(t) < 110:
            return t.title() if t.isupper() else t
        if blocks[j].kind == "p" and re.match(r"^\d{1,2}\.\s+[A-Z][A-Za-z ,&\-]{3,70}$", t) and blocks[j].emph >= 0.5:
            return "Note " + t.title() if t.isupper() else "Note " + t
    return None


def _units_near(blocks: list[Block], i: int) -> Optional[str]:
    for j in range(i, max(i - 8, 0), -1):
        m = re.search(r"\((?:in|amounts in|dollars in)?\s*(millions|thousands|billions|NT\$ (?:millions|billions|thousands)|€ (?:millions|thousands))[^)]*\)|\bin (millions|thousands|billions)\b", blocks[j].text, re.I)
        if m:
            return (m.group(0).strip("() ")).lower()
    return None


def schedule_tables(blocks: list[Block], kind: str) -> list[dict]:
    """Runs of >= 3 consecutive table rows labelled 20YY / Thereafter, with context text that says maturities of debt (kind="debt") or lease liabilities ("lease")."""
    out: list[dict] = []
    i = 0
    while i < len(blocks):
        b = blocks[i]
        if b.kind == "row" and _YEAR_ROW.match(b.text.split(" | ")[0]) and _row_values(b.text)[1]:
            j = i
            rows = []
            while j < len(blocks) and blocks[j].kind == "row" and (_YEAR_ROW.match(blocks[j].text.split(" | ")[0]) or re.match(r"^total\b", blocks[j].text, re.I)):
                lab, vals = _row_values(blocks[j].text)
                if vals:
                    rows.append({"label": lab, "values": vals, "raw": blocks[j].text})
                j += 1
            ctx = " ".join(blocks[k].text for k in range(max(i - 6, 0), i)).lower()
            near = " ".join(blocks[k].text for k in range(max(i - 3, 0), i)).lower()
            years = [r for r in rows if _YEAR_ROW.match(r["label"])]
            is_lease = "lease" in near
            is_debt = bool(re.search(r"maturit|repayment|principal|scheduled", ctx)) and bool(re.search(r"debt|borrowings|notes|bonds|obligations|loans|financing", ctx)) and not is_lease
            if len(years) >= 3 and ((kind == "lease" and is_lease) or (kind == "debt" and is_debt)):
                head = blocks[i - 1] if i > 0 and blocks[i - 1].kind == "row" else None
                cols = [c.strip() for c in head.text.split(" | ")] if head and " | " in head.text and not _row_values(head.text)[1] else None
                out.append({"rows": rows, "unit": _units_near(blocks, i), "note": _note_heading(blocks, i), "at": i, "columns": cols})
            i = max(j, i + 1)
        else:
            i += 1
    return out


def lease_tables(blocks: list[Block]) -> list[dict]:
    """Lease maturity tables headed by a row such as "Maturity Analysis of Lease Liabilities | Operating Leases | Finance Leases"."""
    out: list[dict] = []
    for i, b in enumerate(blocks):
        if b.kind == "row" and re.search(r"lease", b.text, re.I) and re.search(r"maturit", b.text, re.I) and " | " in b.text:
            rows = []
            for j in range(i + 1, min(i + 14, len(blocks))):
                if blocks[j].kind != "row":
                    break
                lab, vals = _row_values(blocks[j].text)
                if vals and (_YEAR_ROW.match(lab) or re.match(r"^(total|less|present value|imputed)", lab, re.I)):
                    rows.append({"label": lab, "values": vals, "raw": blocks[j].text})
            if sum(1 for r in rows if _YEAR_ROW.match(r["label"])) >= 3:
                out.append({"rows": rows, "unit": _units_near(blocks, i) or (re.search(r"\(([^)]*(?:millions|thousands|billions)[^)]*)\)", b.text, re.I) or [None, None])[1], "note": _note_heading(blocks, i), "at": i, "columns": [c.strip() for c in b.text.split(" | ")]})
    return out


def _table_result(tables: list[dict], meta: Meta, default: str) -> dict:
    if not tables:
        return _awaiting("no maturity table found")
    t = tables[0]
    sect = t["note"] or default
    return {"status": "ok", "unit": t["unit"], "rows": t["rows"][:12], "columns": t.get("columns"), "cite": meta.cite(sect)}


def _sentences_matching(blocks: list[Block], rx: re.Pattern, lo: int, hi: int, limit: int, minimum: int = 60) -> list[str]:
    out: list[str] = []
    for p in paragraphs(blocks, lo, hi):
        for s in sentences(p):
            if minimum <= len(s) <= 600 and rx.search(s) and s not in out:
                out.append(s)
                if len(out) >= limit:
                    return out
    return out


_BUCKET_HEAD = re.compile(r"less than\s*1\s*year|within\s*1\s*year|1\s*(?:-|to)\s*3\s*years|1\s*year or less", re.I)


def contractual_obligations(blocks: list[Block]) -> Optional[dict]:
    """A "payments due by period" table (20-F "Cash Requirements" / 10-K contractual obligations): a header row with period buckets, then one row per obligation."""
    for i, b in enumerate(blocks):
        if b.kind == "row" and _BUCKET_HEAD.search(b.text) and re.search(r"total", b.text, re.I):
            header = [c.strip() for c in b.text.split(" | ")]
            rows = []
            for j in range(i + 1, min(i + 14, len(blocks))):
                if blocks[j].kind != "row":
                    if rows:
                        break
                    continue
                lab, vals = _row_values(blocks[j].text)
                if len(vals) >= 2:
                    rows.append({"label": lab, "values": vals, "raw": blocks[j].text})
            if len(rows) >= 2:
                return {"header": header, "rows": rows, "unit": _units_near(blocks, i + 3) or _units_near(blocks, i), "note": _note_heading(blocks, i), "at": i}
    return None


def _segment_table(blocks: list[Block], meta: Meta) -> dict:
    heads = find_headings(blocks, 0, len(blocks), r"segment (information|reporting|results)|^segment|operating segments")
    heads.sort(key=lambda h: 0 if re.match(r"^note\s*\d+", blocks[h].text, re.I) else 1)
    for h in heads:
        head_at = next((j for j in range(h + 1, min(h + 90, len(blocks)))
                        if blocks[j].kind == "row" and len([c for c in blocks[j].text.split(" | ") if re.fullmatch(r"20\d\d", c.strip())]) >= 2), None)
        if head_at is None:
            continue
        group, rows = "", []
        for j in range(head_at + 1, min(head_at + 70, len(blocks))):
            blk = blocks[j]
            if blk.kind != "row":
                if rows:
                    break
                continue
            lab, vals = _row_values(blk.text)
            if not vals and " | " not in blk.text:
                group = blk.text
            elif len(vals) >= 2 and re.match(r"^(revenue|net sales|net revenue|operating income|income from operations|operating profit)", lab, re.I) and len(rows) < 8:
                rows.append({"label": (group + " — " if group else "") + lab, "values": vals[:3], "raw": blk.text})
        if len(rows) >= 2 and sum(1 for r in rows if " — " in r["label"]) >= 2:
            cols = [c.strip() for c in blocks[head_at].text.split(" | ")][:4]
            return {"status": "ok", "unit": _units_near(blocks, head_at), "columns": cols, "rows": rows, "cite": meta.cite(_note_heading(blocks, h) or blocks[h].text.title())}
    return _awaiting("no segment table found")


def extract_footnotes(blocks: list[Block], items: dict[str, Span], meta: Meta, form: str) -> dict:
    out: dict[str, Any] = {}
    debt = schedule_tables(blocks, "debt")
    out["debt"] = _table_result(debt, meta, "Financial statement notes — debt")
    co = contractual_obligations(blocks)
    co_cite = meta.cite((co or {}).get("note") or "Contractual obligations (payments due by period)") if co else None
    if out["debt"]["status"] != "ok" and co:                              # no year-by-year schedule: the filing's own period buckets
        rows = [r for r in co["rows"] if re.search(r"debt|borrowings|bonds|notes payable|loans", r["label"], re.I)]
        if rows:
            out["debt"] = {"status": "ok", "unit": co["unit"], "columns": co["header"], "rows": rows, "cite": co_cite}
    if out["debt"]["status"] != "ok":                                      # still nothing: a sentence that lists several maturity years
        sn = _sentences_matching(blocks, re.compile(r"maturit", re.I), 0, len(blocks), 40)
        sn = [x for x in sn if len(re.findall(r"\b20[2-4]\d\b", x)) >= 3 and re.search(r"debt|borrowings|notes|loans|bonds", x, re.I)]
        if sn:
            out["debt"] = {"status": "ok", "unit": None, "rows": [], "bullets": [_bullet("Debt maturities", sn[0], meta.cite("Financial statement notes — debt"))], "cite": meta.cite("Financial statement notes — debt")}
    leases = lease_tables(blocks) or schedule_tables(blocks, "lease")
    out["leases"] = _table_result(leases, meta, "Financial statement notes — leases")
    if out["leases"]["status"] != "ok" and co:
        rows = [r for r in co["rows"] if re.search(r"lease", r["label"], re.I)]
        if rows:
            out["leases"] = {"status": "ok", "unit": co["unit"], "columns": co["header"], "rows": rows, "cite": co_cite}
    if co:                                                                 # CapEx / purchase commitments from the same table
        rows = [r for r in co["rows"] if re.search(r"purchase|capital (?:expenditure|commitment)|construction|commitment", r["label"], re.I)]
        out["commitments"] = {"status": "ok", "unit": co["unit"], "columns": co["header"], "rows": rows, "cite": co_cite} if rows else _awaiting("no purchase or CapEx commitment row found")
    else:
        out["commitments"] = _awaiting("no contractual-obligations table found")
    tax = _sentences_matching(blocks, re.compile(r"(effective (?:income )?tax rate|statutory (?:income )?tax rate|corporate income tax rate|applied a tax rate)", re.I), 0, len(blocks), 6, 40)
    tax = [t for t in tax if re.search(r"\d", t) and not re.search(r"could increase|may increase|adversely", t, re.I)][:2]
    out["tax"] = {"status": "ok", "bullets": [_bullet("Tax-rate drivers", t, meta.cite("Income taxes (notes / MD&A)")) for t in tax]} if tax else _awaiting("no tax-rate commentary found")
    # contingencies: the note, else Item 3 / Item 8 legal proceedings
    cont: list[dict] = []
    for h in find_headings(blocks, 0, len(blocks), r"^(note\s*\d+\s*[—–:\-.]\s*)?(commitments and )?contingenc\w*( and commitments)?|^litigation and other contingencies|^legal proceedings$"):
        if blocks[h].text.lower().startswith("item"):
            continue
        end = heading_end(blocks, h, len(blocks), 40)
        for para in paragraphs(blocks, h + 1, end)[:2]:
            first = sentences(para)[0]
            cont.append(_bullet("Contingencies", first if len(first) > 60 else para, meta.cite(blocks[h].text.title() if blocks[h].text.isupper() else blocks[h].text)))
        if cont:
            break
    if not cont and "3" in items and form == "10-K":
        for para in paragraphs(blocks, items["3"].lo, items["3"].hi)[:2]:
            cont.append(_bullet("Legal proceedings", para, meta.cite("Item 3")))
    out["contingencies"] = {"status": "ok", "bullets": cont[:3]} if cont else _awaiting("no contingencies note or legal-proceedings text found")
    out["segments"] = _segment_table(blocks, meta)
    parts = [out[k]["status"] for k in ("debt", "leases", "commitments", "tax", "contingencies", "segments")]
    out["status"] = "ok" if "ok" in parts else "awaiting"
    if out["status"] != "ok":
        out["label"] = AWAITING
    return out


# ---- D. risks -----------------------------------------------------------------------------------------------------------------------
_RISK_BOILER = re.compile(r"(general economic|macroeconomic conditions|stock price|share price|volatil\w+ of (?:our|the) (?:stock|share)|dividend|pandemic|epidemic|forward-looking|"
                          r"market price of our|trading price|anti-takeover|unable to (?:pay|declare)|climate change(?:,)? (?:could|may) (?:harm|affect)|natural disasters?)", re.I)


def extract_risks(blocks: list[Block], span: Optional[Span], meta: Meta, label: str) -> dict:
    if not span or span.size(blocks) < 800:
        return _awaiting("Item 1A / Item 3.D risk-factor section not found in this filing")
    out: list[dict] = []
    category = ""
    hi = min(span.hi, span.lo + 500)
    for i in range(span.lo, hi):
        b = blocks[i]
        if b.kind != "p":
            continue
        head: Optional[str] = None
        from_lead = False
        if b.emph >= 0.9 and b.text.isupper() and len(b.text) < 90:
            category = b.text.title()
            continue
        if b.emph >= 0.9 and 45 <= len(b.text) <= 330 and b.text.endswith("."):
            head = b.text
        elif b.emph < 0.5 and 4 <= len(b.lead) <= 130 and b.lead.rstrip().endswith((".", ":")):
            head = b.lead.rstrip(" :")
            from_lead = True
            if not head.endswith("."):
                head += "."
        elif b.emph >= 0.9 and len(b.text) < 90 and i + 1 < hi and not b.text.isupper():
            category = b.text
            continue
        if not head or _RISK_BOILER.search(head) or (from_lead and re.match(r"^(other|additional|general)\b", head, re.I)):
            continue
        body = next((x.text for x in blocks[i + 1:i + 5] if x.kind == "p" and x.emph < 0.9 and len(x.text) > 80), "")
        body = re.sub(r"^" + re.escape(head.rstrip(".")) + r"[.:]?\s*", "", body)
        first = sentences(b.text[len(b.lead):].strip())[0] if from_lead and len(b.text) > len(b.lead) + 40 else (sentences(body)[0] if body else "")
        text = head if not (from_lead and len(head) < 45 and first) else head.rstrip(".") + " — " + first          # a terse lead-in ("Access limitations.") needs its own sentence to read as a risk
        out.append({"label": category or "Risk factor", "text": clip(text, 300), "support": None if text != head else (clip(first, 300) if first else None), "cite": meta.cite(label)})
        if len(out) >= 4:
            break
    if not out:                                                          # filings whose risk headings are short topic labels, not sentences (Amazon "We Face Intense Competition", Pfizer "COMPETITIVE PRODUCTS")
        cat_rx = re.compile(r"(risks?( factors)?:?$|^risks? (related|relating)|^summary|^forward-looking)", re.I)
        for i in range(span.lo, hi):
            b = blocks[i]
            if b.kind != "p" or b.emph < 0.9 or not (12 <= len(b.text) <= 160) or b.text.endswith((".", ":")) or cat_rx.search(b.text) or _RISK_BOILER.search(b.text):
                continue
            body = next((x.text for x in blocks[i + 1:i + 4] if x.kind == "p" and x.emph < 0.9 and len(x.text) > 80), "")
            first = sentences(body)[0] if body else ""
            if not first:
                continue
            title = b.text.title() if b.text.isupper() else b.text
            out.append({"label": "Risk factor", "text": clip(f"{title} — {first}", 300), "support": None, "cite": meta.cite(label)})
            if len(out) >= 4:
                break
    if not out:                                                          # annual-report layouts list risk headlines in two-column table rows
        for i in range(span.lo, hi):
            if blocks[i].kind == "row":
                for cell in blocks[i].text.split(" | "):
                    if 35 <= len(cell) <= 260 and cell[:1].isupper() and not cell.endswith(".") and not _RISK_BOILER.search(cell) and not re.match(r"^(strategic|operations|finance and reporting|compliance|other)\b", cell, re.I):
                        out.append({"label": "Risk factor", "text": cell, "support": None, "cite": meta.cite(label)})
            if len(out) >= 4:
                out = out[:4]
                break
    return {"status": "ok", "bullets": out} if out else _awaiting("no risk-factor headings found in the section")


def find_named_section(blocks: list[Block], pattern: str, stop: str, min_size: int = 800, max_blocks: int = 400) -> Optional[Span]:
    """Annual reports without Item headings (ASML): a heading named like the section, up to the next heading that matches `stop`."""
    best: Optional[Span] = None
    stop_rx = re.compile(stop, re.I)
    for i in find_headings(blocks, 0, len(blocks), pattern):
        end = next((j for j in range(i + 1, min(len(blocks), i + max_blocks)) if _is_heading(blocks[j], 60) and stop_rx.search(blocks[j].text)), min(len(blocks), i + max_blocks))
        sp = Span("named", i + 1, end, blocks[i].text)
        if not best or sp.size(blocks) > best.size(blocks):
            best = sp
    return best if best and best.size(blocks) >= min_size else None


# ---- orchestration ------------------------------------------------------------------------------------------------------------------
def extract_all(blocks: list[Block], meta: Meta) -> dict:
    """Run the four extractors over cleaned blocks and assemble the JSON the frontend renders."""
    form = meta.form
    items = split_items(blocks)
    if form == "10-K":
        biz_span, mda_span, risk_span = items.get("1"), items.get("7"), items.get("1A")
        biz_label, mda_label, risk_label = "Item 1", "Item 7 MD&A", "Item 1A"
        alt_mda = find_named_mdna(blocks)
        if not (biz_span and biz_span.size(blocks) >= 400):
            ch = find_chapter(blocks, *CH10K_BUSINESS, min_size=1500)
            biz_span, biz_label = (ch, "10-K Business section") if ch else (biz_span, biz_label)
        if not ((mda_span and mda_span.size(blocks) >= 1500) or alt_mda):
            ch = find_chapter(blocks, *CH10K_MDNA, min_size=2500)
            mda_span, mda_label = (ch, "10-K MD&A section") if ch else (mda_span, mda_label)
        if not (risk_span and risk_span.size(blocks) >= 800):
            ch = find_chapter(blocks, *CH10K_RISKS, min_size=3000)
            risk_span, risk_label = (ch, "10-K Risk Factors section") if ch else (risk_span, risk_label)
    else:  # 20-F
        biz_span, mda_span = items.get("4"), items.get("5")
        biz_label, mda_label, risk_label = "Item 4", "Item 5 Operating and Financial Review", "Item 3.D"
        risk_span = None
        if items.get("3"):
            rh = find_headings(blocks, items["3"].lo, items["3"].hi, r"^risk factors$")
            risk_span = Span("3D", rh[0] + 1, items["3"].hi, "Risk Factors") if rh else items["3"]
        alt_mda = None
        if not (biz_span and biz_span.size(blocks) > 400):           # annual-report layout with no Item headings (ASML): use its named chapters
            biz_span = find_chapter(blocks, *CH_BUSINESS) or biz_span
            biz_label = "20-F Strategic Report"
        if not (mda_span and mda_span.size(blocks) > 1500):
            mda_span = find_chapter(blocks, *CH_MDNA, min_size=2500) or mda_span
            mda_label = "20-F Strategic Report — CFO review"
        if not (risk_span and risk_span.size(blocks) > 800):
            risk_span = find_named_section(blocks, r"^risk factors$", r"^(information security|corporate governance|2\. corporate governance)$", 800, 400) or risk_span
            risk_label = "Risk factors"
    comp_span = biz_span
    return {
        "business": extract_business(blocks, biz_span, meta, biz_label),
        "competitors": extract_competitors(blocks, comp_span, meta, biz_label),
        "mdna": extract_mdna(blocks, mda_span, meta, mda_label, alt_mda),
        "footnotes": extract_footnotes(blocks, items, meta, form),
        "risks": extract_risks(blocks, risk_span, meta, risk_label),
    }


def latest_annual_filing(client: SecClient, ciks: list[int]) -> dict:
    """The most recent 10-K or 20-F across a registrant's CIKs (a holding-company successor keeps its history under the old CIK)."""
    best: Optional[dict] = None
    sic, sic_desc = None, None
    for cik in ciks:
        try:
            sub = client.get_json(SUBMISSIONS_URL.format(cik=cik))
        except SecError as e:
            if e.status == 404:
                continue
            raise
        if not sic and sub.get("sic"):
            sic, sic_desc = str(sub["sic"]), sub.get("sicDescription") or None     # official 4-digit SEC industry code, as published by EDGAR
        rec = (sub.get("filings") or {}).get("recent") or {}
        for i, form in enumerate(rec.get("form") or []):
            if form in ANNUAL_FORMS:
                cand = {"form": form, "filed": rec["filingDate"][i], "accession": rec["accessionNumber"][i], "doc": rec["primaryDocument"][i], "cik": cik,
                        "name": sub.get("name") or ""}
                if best is None or cand["filed"] > best["filed"]:
                    best = cand
                break                                                     # the list is newest-first: the first annual form of this CIK is its latest
    if not best:
        raise FilingError("no 10-K or 20-F annual report found for this company on SEC EDGAR")
    best["sic"], best["sicDescription"] = sic, sic_desc
    acc = best["accession"].replace("-", "")
    best["url"] = ARCHIVE_URL.format(cik=best["cik"], acc=acc, doc=best["doc"])
    best["index_url"] = INDEX_URL.format(cik=best["cik"], acc=acc)
    return best


def build_filing_qualitative(ticker: str, ciks: list[int], client: Optional[SecClient] = None, name_index: Optional[dict[str, str]] = None,
                             now: Optional[datetime] = None, latest: Optional[dict] = None) -> dict:
    """Locate the latest 10-K / 20-F, parse it and return the structured, cited summary. Never raises for a missing filing: returns status "awaiting"."""
    client = client or SecClient()
    stamp = (now or datetime.now(timezone.utc)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    base: dict[str, Any] = {"schema": SCHEMA, "parser": PARSER_VERSION, "ticker": ticker.upper(), "cik": ciks[0], "source": "SEC EDGAR (official filing, parsed by CompanyMicroRadar)", "generated_at": stamp}
    try:
        f = latest or latest_annual_filing(client, ciks)
    except (FilingError, SecError) as e:
        return {**base, "status": "awaiting", "label": AWAITING, "reason": str(e)[:200]}
    base["filing"] = {"form": f["form"], "filed": f["filed"], "accession": f["accession"], "url": f["url"], "index_url": f["index_url"]}
    base["entity"] = f["name"]
    base["sic"], base["sic_description"] = f.get("sic"), f.get("sicDescription")
    try:
        raw = client.get(f["url"], accept="text/html, */*").content
        blocks = clean_blocks(html_to_blocks(raw))
    except (SecError, FilingError) as e:
        return {**base, "status": "awaiting", "label": AWAITING, "reason": f"filing document could not be read: {str(e)[:160]}"}
    if name_index is None:
        try:
            name_index = build_name_index(client.get_json(TICKERS_URL))
        except SecError:
            name_index = {}
    meta = Meta(ticker.upper(), ciks[0], f["name"], f["form"], f["filed"], f["url"], name_index)
    sections = extract_all(blocks, meta)
    ok = [k for k, v in sections.items() if v.get("status") in ("ok", "none")]
    return {**base, "status": "ok" if ok else "awaiting", **({} if ok else {"label": AWAITING}), **sections}


if __name__ == "__main__":      # python -m us_macro_monitor.ingestion.sec_filing_sections MSFT  -> prints the JSON for one ticker (live, polite)
    tk = (sys.argv[1] if len(sys.argv) > 1 else "MSFT").upper()
    c = SecClient()
    table = c.get_json(TICKERS_URL)
    cik = {str(r["ticker"]).upper(): int(r["cik_str"]) for r in table.values() if isinstance(r, dict)}.get(tk)
    if cik is None:
        sys.exit(f"{tk}: not in SEC's ticker list")
    print(json.dumps(build_filing_qualitative(tk, [cik, *PREDECESSORS.get(tk, [])], c, build_name_index(table)), indent=1, ensure_ascii=False))
