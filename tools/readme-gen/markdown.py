"""Find or update owned README blocks while preserving every unowned slice."""

from __future__ import annotations

import base64
import binascii
import json
import re
from dataclasses import dataclass

from collect import headings, markdown_lines

MARKER = re.compile(r"^ {0,3}<!-- whack:readme:(start|end):([a-z0-9][a-z0-9-]*) -->[ \t]*$")
CACHE = re.compile(r"^<!-- whack:readme:analysis:([0-9a-f]{64}):([A-Za-z0-9+/=]+) -->$", re.M)
FOOTER = re.compile(r"^(?:team\b|contributors\b|contributing\b|licen[cs]e\b|sources\b|(?:acknowledg|credit))", re.I)


@dataclass(frozen=True)
class Block:
    start: int
    body_start: int
    body_end: int
    end: int


def blocks(text: str) -> dict[str, Block]:
    found = {}
    opening = None
    for offset, line, fenced in markdown_lines(text):
        match = MARKER.fullmatch(line.rstrip("\r\n")) if not fenced else None
        if not match:
            continue
        kind, section = match.groups()
        if kind == "start":
            if opening or section in found:
                raise ValueError(f"nested or duplicate README marker for {section}")
            opening = (section, offset, offset + len(line))
        elif not opening or opening[0] != section:
            raise ValueError(f"unmatched README end marker for {section}")
        else:
            found[section] = Block(opening[1], opening[2], offset, offset + len(line))
            opening = None
    if opening:
        raise ValueError(f"missing README end marker for {opening[0]}")
    return found


def unmarked(text: str, found: dict[str, Block]) -> str:
    for block in reversed(found.values()):
        text = text[:block.start] + text[block.end:]
    return text


def read_cache(text: str, found: dict[str, Block], owned: dict[str, dict]) -> dict | None:
    for section, block in found.items():
        if section not in owned:
            continue
        match = CACHE.search(text[block.body_start:block.body_end].replace("\r\n", "\n"))
        if match and len(match[2]) <= 32_000:
            try:
                raw = base64.b64decode(match[2], validate=True)
                return {"fingerprint": match[1], "result": json.loads(raw)}
            except (binascii.Error, UnicodeError, ValueError):
                continue
    return None


def cache_line(digest: str, result: dict) -> str:
    encoded = base64.b64encode(json.dumps(result, ensure_ascii=True, sort_keys=True, separators=(",", ":")).encode()).decode()
    return f"<!-- whack:readme:analysis:{digest}:{encoded} -->"


def covered_sections(text: str, sections: dict[str, dict]) -> set[str]:
    titles = [title for _, title, _, _ in headings(text)]
    # Recognize hand-written run instructions and bold pseudo-headings in existing READMEs.
    unquoted = "\n".join(line.rstrip("\r\n") for _, line, fenced in markdown_lines(text) if not fenced)
    titles.extend(re.findall(r"(?m)^\s*\*\*(?:\d+\.\s*)?([^*\n]+?)[:.]?\*\*", unquoted))
    if re.search(r"\bload unpacked\b", unquoted, re.I):
        titles.append("Load unpacked")
    return {
        section for section, metadata in sections.items()
        if any(re.search(metadata["aliases"], title.strip(), re.I) for title in titles)
    }


def surrounded(original: str, offset: int, content: str, newline: str) -> str:
    prefix, suffix = original[:offset], original[offset:]
    leading = ""
    if prefix and not prefix.endswith(("\n", "\r")):
        leading = newline * 2
    elif prefix and not re.search(r"(?:\r\n|\r|\n)[ \t]*(?:\r\n|\r|\n)$", prefix):
        leading = newline
    trailing = newline if suffix and not suffix.startswith(("\n", "\r")) else ""
    return leading + content + trailing


def update(text: str, found: dict[str, Block], bodies: dict[str, str], sections: dict[str, dict],
           digest: str = "", analysis: dict | None = None) -> str:
    newline_match = re.search(r"\r\n|\n|\r", text)
    newline = newline_match[0] if newline_match else "\n"
    blank = {
        section for section in found if section in sections and section not in bodies
    }
    if bodies and analysis is not None:
        first = next(iter(bodies))
        bodies = dict(bodies)
        bodies[first] = f"{bodies[first]}\n\n{cache_line(digest, analysis)}"
    changes = []
    new_blocks = {}
    for section, body in bodies.items():
        rendered = body.strip("\n").replace("\n", newline) + newline
        if section in found:
            block = found[section]
            changes.append((block.body_start, block.body_end, rendered))
        else:
            new_blocks[section] = (
                f"<!-- whack:readme:start:{section} -->{newline}{rendered}"
                f"<!-- whack:readme:end:{section} -->{newline}"
            )
    for section in blank:
        block = found[section]
        changes.append((block.body_start, block.body_end, ""))

    def outside_marker(offset: int) -> bool:
        return all(not block.start <= offset < block.end for block in found.values())

    manual_headings = [
        (level, title, start) for level, title, start, _ in headings(text)
        if outside_marker(start)
    ]
    footer = next((start for level, title, start in manual_headings if level <= 2 and FOOTER.match(title)), len(text))
    after_intro = next((start for level, title, start in manual_headings if level == 2), footer)
    opening = [body for section, body in new_blocks.items() if section in {"overview", "problem"}]
    others = [body for section, body in new_blocks.items() if section not in {"overview", "problem"}]
    if after_intro == footer:
        opening.extend(others)
        others = []
    for offset, group in [(after_intro, opening), (footer, others)]:
        if group:
            content = surrounded(text, offset, newline.join(group), newline)
            changes.append((offset, offset, content))
    for start, end, replacement in sorted(changes, reverse=True):
        text = text[:start] + replacement + text[end:]
    return text
