"""The Wiktionary parser against real pages (saved 2026-10-30): the words that came out wrong with the first parser."""
import json
from pathlib import Path

import pytest

from app.services.dictionary import lookup as L

PAGES = json.loads((Path(__file__).parent / "fixtures" / "wiktionary-pages.json").read_text())


class Saved(L.Wiktionary):
    def __init__(self):
        pass

    def page(self, title):
        return PAGES.get(title)


@pytest.fixture
def wk():
    return Saved()


def test_zeit_is_the_noun_not_the_clipping_of_uhrzeit(wk):
    i = wk.info("Zeit", "de", True)
    assert i.lemma is None and i.gender == "f" and i.gloss.startswith("time")
    assert i.gloss not in ("", ")")


def test_warten_as_a_noun_has_a_gender_and_a_meaning(wk):
    i = wk.info("Warten", "de", True)
    assert i.is_noun and i.gender == "n" and i.gloss and "wait" in i.gloss


def test_a_form_goes_to_its_lemma(wk):
    i = wk.info("leiht", "de", False)
    assert i.lemma == "leihen" and "borrow" in i.gloss


def test_line_start_words_and_meanings_are_clean(wk):
    for word in ("Nun", "Wer", "Leiht", "Warten"):
        i = wk.info(word, "de", None)
        assert i.gloss and "(see" not in i.gloss and i.gloss.count("(") == i.gloss.count(")")


def test_clean_gloss_drops_pointers_and_empty_brackets():
    assert L.clean_gloss("who; what, which (one) (see usage notes)") == "who; what, which (one)"
    assert L.clean_gloss("{{clipping of|de|Uhrzeit}})") == ""
    assert L.clean_gloss("()") == ""


def test_a_capitalised_line_start_word_is_not_lowercased_unless_it_is_a_form(wk):
    # "Zeit" at the start of a line: the preposition page must not turn the noun's headword into "zeit"
    i = wk.info("Zeit", "de", None)
    assert i.lemma is None  # so the headword stays as sung


def test_the_inline_gender_form_reads_as_masculine():
    page = "==German==\n===Noun===\n{{de-noun|<m,,en.weak_n>}}\n# gentleman; Mr\n"
    r = L.readings(page, "German", "de")[0]
    assert (r.pos, r.gender) == ("noun", "m")
    plural = "==German==\n===Noun===\n{{de-noun|<m-p>}}\n# people\n"
    assert L.readings(plural, "German", "de")[0].gender is None


# ---------- English (the meaning of a word when the song and the translation language are both English) ----------
def test_an_english_plural_is_the_noun_and_its_meaning_comes_from_the_singular(wk):
    i = wk.info("pieces", "en", False)
    assert (i.lemma, i.pos) == ("piece", "noun") and i.gloss.startswith("A part of a larger whole")


def test_an_english_noun_lemma_is_read_from_the_lowercase_page_not_the_surname(wk):
    i = wk.info("children", "en", False)
    assert i.lemma == "child" and i.gloss.startswith("A person who has not yet reached adulthood")


def test_an_english_word_whose_senses_are_usage_notes_still_has_a_meaning(wk):
    assert wk.info("the", "en", False).gloss.startswith("Used before a noun")
    assert "future action" in wk.info("gonna", "en", False).gloss


def test_a_comparative_of_two_words_goes_to_the_first(wk):
    assert wk.info("better", "en", False).lemma == "good"


# ---------- Ukrainian and Polish ----------
def test_a_ukrainian_form_goes_to_its_lemma_without_the_stress_mark(wk):
    i = wk.info("пісні", "uk", False)
    assert i.lemma == "пісня" and i.gloss.startswith("song")


def test_a_polish_form_with_no_definition_line_takes_its_lemma_from_the_head(wk):
    i = wk.info("domu", "pl", False)
    assert (i.lemma, i.pos) == ("dom", "noun") and "house" in i.gloss


def test_a_polish_verb_whose_senses_sit_a_level_deeper_still_has_a_meaning(wk):
    i = wk.info("kocham", "pl", False)
    assert i.lemma == "kochać" and i.gloss.startswith("to love")
