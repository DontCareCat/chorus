from app.services.lyrics.lrc import parse_lyrics_text
from app.services.lyrics.normalizer import normalize


def test_punctuation_alone_joins_the_line_before():
    n = normalize(parse_lyrics_text("[00:01.00]?\n[00:02.00]Hello there\n[00:04.00]...\n[00:09.00]Bye"), 20)
    assert [(l.start, l.end, l.text) for l in n.lines] == [(2.0, 4.0, "Hello there ..."), (9.0, 14.0, "Bye")]


def test_punctuation_alone_unsynced():
    assert [l.text for l in normalize(parse_lyrics_text("Hello\n!!!\nBye"), 20).lines] == ["Hello !!!", "Bye"]
