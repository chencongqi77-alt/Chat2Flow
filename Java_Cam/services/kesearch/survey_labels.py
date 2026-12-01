"""Display casing for survey topics. Original paper titles and evidence stay in their sources."""
from collections import Counter, defaultdict
import re


_SURVEY = r"(?:(?:a|an)\s+)?(?:(?:comprehensive|systematic|literature)\s+)*survey"
_TOPIC = re.compile(r"^" + _SURVEY + r"\s+(?:on|of)\s+(.+)$", re.I)
_SUBTITLE = re.compile(r"^" + _SURVEY + r"\b", re.I)


def survey_topic(title):
    parts = re.split(r"[:：]", title, maxsplit=2)
    main = parts[0].strip()
    topic = _TOPIC.fullmatch(main)
    if topic:
        return topic[1]
    if len(parts) > 1 and _SUBTITLE.match(parts[1].strip()):
        return main
    return title


# Han text can touch an English name without whitespace. Accented Latin and Greek letters
# remain part of their original words and scientific identifiers.
_HAN = r"\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002fa1f\U00030000-\U000323af"
_START = rf"(?:(?<!\w)|(?<=[{_HAN}]))"
_END = rf"(?=$|\W|[{_HAN}])"
_WORD = re.compile(rf"[{_HAN}]+|[^\W_{_HAN}]+(?:_[^\W{_HAN}]+)*")
_PROTECTED = re.compile(
    r"`[^`\n]+`|\$[^$\n]+\$|\\\(.*?\\\)|\\\[.*?\\\]|"
    r"https?://[^\s]+|\b10\.\d{4,9}/[^\s]+|"
    rf"{_START}(?:(?:Homo|Escherichia|Drosophila|Arabidopsis|Saccharomyces|[A-Z]\.)\s+[a-z]{{2,}}|"
    rf"[α-ωΑ-Ω][-‑][A-Za-z][A-Za-z0-9]*){_END}|"
    rf"{_START}[A-Za-z]\s*(?:[=≈≠≤≥<>+×÷∝]\s*[A-Za-z0-9.]+)+"
)
# Model versions, sequencing assays and mathematical test names can have meaningful suffix case.
_IDENTIFIER = re.compile(
    _START + r"(?:[A-Za-z][A-Za-z0-9]*[-‑](?:\d[A-Za-z0-9]*(?:\.\d+[a-z]*)*|seq|uncased|cased|base)"
    r"(?:[-‑](?:mini|large|base|instruct|uncased|cased))*|[ptz][-‑](?:values?|tests?))" + _END, re.I
)
_TOKENS = re.compile(f"(?P<protected>{_PROTECTED.pattern})|(?P<identifier>(?i:{_IDENTIFIER.pattern}))|"
                     f"(?P<word>{_WORD.pattern})")
_MINOR = set("a an and as at but by for from in into nor of on onto or per the to via vs with".split())
# Short ordinary words and abbreviations can look identical in an uppercase heading.
_SHORT_WORDS = set(
    "aim aims all also any are art base best both can case data deep each end few fine full "
    "how it its key last law laws less long loss low main many more most must near need new "
    "no non not one only open our out over part past post pre role self set sets some step "
    "task term test text than that them then they this time tool two type use used uses user "
    "very ways well what when who why will word work year zero".split()
)
_KNOWN = {word.casefold(): word for word in (
    "AI API APIs BERT ChatGPT CNN CNNs CPU CPUs DNA EHR GAN GANs GLUE GPT GPU GPUs "
    "LLM LLMs LSTM NLP NLU NER OpenAI PDF RAG RNA RoBERTa T5 TransformerXL arXiv pH"
).split()}
# A lower-case prefix inside a scientific identifier is significant even at the start of a title.
_MIXED = re.compile(r"[a-z][A-Z]|[A-Z]{2,}[a-z]")


class SurveyLabelFormatter:
    """Index source spellings once, then call the formatter on each diagram label."""

    def __init__(self, texts=()):
        forms = defaultdict(Counter)
        self._ordinary = Counter()
        for text in texts:
            if not isinstance(text, str):
                continue
            for line in text.splitlines():
                if not any(c.islower() for c in line):
                    continue
                for match in _WORD.finditer(line):
                    word = match[0]
                    if not word.isascii():
                        continue
                    if word.islower():
                        self._ordinary[word] += 1
                    if _MIXED.search(word) or (word.isalnum() and not word.isalpha() and not word.isdigit()):
                        forms[word.casefold()][word] += 1
                    elif len(word) > 1 and word.isupper():
                        # An uppercase heading embedded in prose is weak evidence for an acronym.
                        left = line[max(0, match.start() - 4):match.start()].rstrip()
                        right = line[match.end():match.end() + 4].lstrip()
                        if not ((left and left[-1].isupper()) or (right and right[:2].isupper())):
                            forms[word.casefold()][word] += 1
                for match in _IDENTIFIER.finditer(line):
                    word = match[0]
                    if not word.isupper():
                        forms[word.casefold()][word] += 1
        self._spellings = {}
        for key, variants in forms.items():
            ranked = variants.most_common(2)
            spelling, count = ranked[0]
            if count > self._ordinary[key] and (len(ranked) == 1 or count > ranked[1][1]):
                self._spellings[key] = spelling

    def __call__(self, label):
        matches = list(_TOKENS.finditer(label))
        if not matches:
            return label
        upper_heading = not any(m.lastgroup == "word" and m[0].isascii() and
                                m[0].casefold() not in _MINOR and any(c.islower() for c in m[0]) and
                                not _MIXED.search(m[0])
                                for m in matches)
        result = []
        end = 0
        for i, match in enumerate(matches):
            word = match[0]
            gap = label[end:match.start()]
            result.append(gap)
            if match.lastgroup == "identifier":
                word = self._spellings.get(word.casefold(), word)
                prefix = re.match(r"[A-Za-z0-9]+", word)[0]
                word = _KNOWN.get(prefix.casefold(), prefix) + word[len(prefix):]
            elif match.lastgroup == "word" and word.isascii():
                primary = i == 0 or i == len(matches) - 1 or ":" in gap or "：" in gap
                word = self._word(word, primary, upper_heading)
            result.append(word)
            end = match.end()
        return "".join(result) + label[end:]

    def _word(self, word, primary, upper_heading):
        key = word.casefold()
        if key in _KNOWN and (key not in {"glue", "rag"} or not word.islower() or key not in self._ordinary):
            return _KNOWN[key]
        if key not in self._spellings and self._ordinary[key] >= 2 and re.fullmatch(r"[A-Z]{2}[a-z]{3,}", word):
            return key.capitalize()
        if _MIXED.search(word) or "_" in word:
            return word
        if key in _MINOR:
            return key.capitalize() if primary else key
        if key in self._spellings and (not word.islower() or key not in self._ordinary):
            return self._spellings[key]
        if not word.isalpha() or len(word) == 1:
            return word
        if word.isupper() and key not in self._ordinary and key not in _SHORT_WORDS:
            if not upper_heading or len(word) <= 4:
                return word
        return key.capitalize()
