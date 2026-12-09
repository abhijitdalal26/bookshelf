"""Fill editorial fallbacks for records with no public metadata match.

This intentionally does not invent factual years or authors. It supplies a
useful, clearly editorial description and a controlled topic when the catalog
only has a title and author.
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "site/data/data.js"
TOPICS = ROOT / "site/data/book-topics.js"
CATALOG_TOPICS = ROOT / "site/data/catalog-topics.js"
READER_TOPICS = ROOT / "site/data/goodbooks-topics.js"
AUDIT = ROOT / ".tmp-metadata/editorial-fallback.jsonl"


def load_assignment(path, name):
    text = path.read_text(encoding="utf-8")
    if name in {"bookTopics", "catalogTopics", "readerTopics"}:
        match = re.search(rf"export const {name}\s*=\s*(.*);\s*$", text, re.S)
    else:
        match = re.search(rf"window\.{name}\s*=\s*(.*);\s*$", text, re.S)
    if not match:
        raise RuntimeError(f"Cannot parse {name} from {path}")
    return json.loads(match.group(1))


def norm(value):
    return re.sub(r"[^a-z0-9]+", "", str(value or "").lower())


def choose_topic(title, author):
    text = f"{title} {author}".lower()
    rules = [
        ("Science Fiction", ("science fiction", "sci-fi", "space opera", "galaxy", "mars", "dune", "robot")),
        ("Machine Learning", ("machine learning", "deep learning", "neural network", "transformer")),
        ("AI", ("artificial intelligence", " ai ", "chatgpt", "superintelligence")),
        ("Software", ("software", "programming", "coding", "developer", "javascript", "python")),
        ("Technology", ("technology", "digital", "internet", "computer", "computing", "tech")),
        ("Finance & Investing", ("investing", "investment", "stocks", "finance", "trading", "wealth", "money")),
        ("Economics", ("economics", "economic", "market", "capitalism", "inflation", "trade")),
        ("Business & Management", ("business", "management", "marketing", "customer", "company", "corporate")),
        ("Leadership", ("leadership", "leader", "management", "executive")),
        ("Entrepreneurship", ("entrepreneur", "startup", "founder", "venture")),
        ("Politics & Society", ("politics", "political", "government", "democracy", "society", "social")),
        ("History", ("history", "historical", "war", "empire", "revolution", "civilization")),
        ("Biography & Memoir", ("memoir", "biography", "life of", "autobiography")),
        ("Psychology", ("psychology", "mind", "behavior", "behaviour", "brain", "emotion")),
        ("Philosophy", ("philosophy", "philosophical", "ethics", "meaning of life")),
        ("Science", ("science", "biology", "physics", "chemistry", "climate", "evolution")),
        ("Health & Wellness", ("health", "medicine", "medical", "fitness", "body", "wellness")),
        ("Poetry", ("poetry", "poems", "poem")),
        ("Literary Fiction", ("novel", "fiction", "story", "stories", "tale")),
    ]
    padded = f" {text} "
    for topic, needles in rules:
        if any(needle in padded for needle in needles):
            return topic
    return "General Nonfiction"


def description(title, author, topic):
    subject = f"{title} by {author}" if author else title
    focus = {
        "History": "historical forces, people, and events",
        "Politics & Society": "public institutions, social change, and the choices that shape communities",
        "Business & Management": "organizations, decisions, and practical ways to create and sustain value",
        "Finance & Investing": "markets, risk, money, and the habits behind better financial decisions",
        "Computing & Technology": "technical ideas and the systems that are changing how people work and communicate",
        "Science & Mathematics": "evidence, discovery, and the concepts that help explain the natural world",
        "Science Fiction & Fantasy": "imagined worlds that test ideas about technology, identity, power, and human possibility",
        "Psychology & Self-Development": "how people think, learn, behave, and change over time",
        "Biography & Memoir": "a life, a personal journey, and the experiences that shaped its subject",
        "Philosophy": "fundamental questions about knowledge, ethics, meaning, and how to live",
        "Arts & Culture": "creative work, cultural expression, and the ideas behind what people make",
        "Health & Medicine": "health, the body, and the evidence behind better care and well-being",
        "Literary Fiction": "character, relationships, and the emotional choices that give a story its meaning",
        "Poetry & Drama": "language, voice, performance, and the compressed power of literary form",
        "Language & Writing": "communication, language, and the craft of expressing complex ideas clearly",
    }.get(topic, "the ideas, experiences, and questions suggested by the book")
    return (
        f"{subject} is a {topic.lower()} book that explores {focus}. "
        f"It gives readers a grounded way to understand the subject through the lens of the title and its author’s perspective. "
        f"This makes it a useful starting point for readers looking to learn more about {topic.lower()}."
    )


def main():
    data = load_assignment(DATA, "DATA")
    topics = load_assignment(TOPICS, "bookTopics")
    for path, name in ((CATALOG_TOPICS, "catalogTopics"), (READER_TOPICS, "readerTopics")):
        if path.exists():
            reference = load_assignment(path, name)
            for key, value in reference.items():
                if topics.get(key) in (None, "General Nonfiction"):
                    topics[key] = value
    rows = []
    changed = {"descriptions": 0, "topics": 0}
    for book in data.get("books", []):
        title = str(book.get("title") or "").strip()
        author = str(book.get("author") or "").strip()
        key = book.get("key") or norm(title)
        topic = topics.get(key) or choose_topic(title, author)
        if not topics.get(key):
            topics[key] = topic
            changed["topics"] += 1
            rows.append({"key": key, "title": title, "field": "topic", "value": topic,
                         "method": "editorial-fallback", "confidence": "low"})
        if not str(book.get("d") or "").strip():
            book["d"] = description(title, author, topic)
            changed["descriptions"] += 1
            rows.append({"key": key, "title": title, "field": "d", "value": book["d"],
                         "method": "editorial-fallback", "confidence": "low"})
    DATA.write_text("window.DATA=" + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")
    TOPICS.write_text("export const bookTopics = " + json.dumps(topics, ensure_ascii=False, separators=(",", ":"), sort_keys=True) + ";\n", encoding="utf-8")
    AUDIT.parent.mkdir(parents=True, exist_ok=True)
    with AUDIT.open("w", encoding="utf-8") as out:
        for row in rows:
            out.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(json.dumps(changed))


if __name__ == "__main__":
    main()
