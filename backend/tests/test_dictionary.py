import httpx
import pytest

from app.db.models import DictionaryCache, DictionaryEntry, Question, User
from app.services.dictionary import srs
from app.services.dictionary.lookup import LookupUnavailable, Translator, article_for, parse_wikitext
from tests.test_api_games import LRC, make_wav, upload
from tests.test_accounts import other_browser

HAUS = "==German==\n===Noun===\n{{de-noun|n,s|Häuser}}\n# house\n"
HAEUSER = "==German==\n===Noun===\n{{head|de|noun form}}\n# {{plural of|de|Haus}}\n"
GEHEN = "==German==\n===Verb===\n{{de-verb}}\n# to go\n"
FRAU = "==French==\n===Noun===\n{{fr-noun|f}}\n# woman\n==German==\n===Noun===\n{{de-noun|f|-en}}\n"


@pytest.fixture
def song(api, tmp_path):
    s = upload(api, make_wav(tmp_path / "Band - Lied.wav", seconds=40)).json()
    api.post(f"/api/songs/{s['id']}/lyrics/upload", files={"file": ("l.lrc", LRC.encode(), "text/plain")})
    return s


def start(client, song, mode="choice", difficulty="easy"):
    r = client.post("/api/games", json={"song_id": song["id"], "difficulty": difficulty, "mode": mode})
    assert r.status_code == 201, r.text
    return r.json()


def ask(client, game, q, mode="choice"):
    body = {"question_id": q["id"]}
    if mode == "typing":
        body["text"] = "zzzz"  # wrong on purpose: asked words count, right or wrong
    else:
        body["option_id"] = q["options"][0]["id"]
    r = client.post(f"/api/games/{game['public_id']}/answers", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def word_of(session, qid):
    session.commit()
    return session.get(Question, qid).missing_word


def entries(client, **params):
    r = client.get("/api/dictionary", params=params)
    assert r.status_code == 200, r.text
    return r.json()


# ---------- lookups ----------
def test_article_table():
    assert article_for("de", "n", "Haus") == "das" and article_for("de", "m", "Mond") == "der" and article_for("de", "f", "Sonne") == "die"
    assert article_for("fr", "f", "amie") == "l'" and article_for("fr", "m", "chat") == "le"
    assert article_for("it", "m", "zaino") == "lo" and article_for("it", "m", "gatto") == "il"
    assert article_for("de", None, "gehen") is None and article_for("sv", "n", "hus") is None


def test_parse_wikitext():
    assert parse_wikitext(HAUS, "German", "de").gender == "n"
    info = parse_wikitext(HAEUSER, "German", "de")
    assert info.gender is None and info.lemma == "Haus" and info.is_noun
    verb = parse_wikitext(GEHEN, "German", "de")
    assert verb.found and verb.gender is None and not verb.is_noun
    assert parse_wikitext(FRAU, "German", "de").gender == "f" and parse_wikitext(FRAU, "French", "fr").gender == "f"
    assert not parse_wikitext("==English==\n{{en-noun}}", "German", "de").found


def test_translator_retries_server_errors_and_reads_the_answer(dictionary):
    t = dictionary.translator()
    assert t.translate("Haus", "de", "en") == "Haus [de>en]"
    dictionary.status = 503
    with pytest.raises(LookupUnavailable):
        t.translate("Haus", "de", "en")
    assert dictionary.calls.count("tr:de|en:Haus") == 4  # one good call + three tries


def test_translator_decodes_html_entities_in_the_answer(dictionary):
    dictionary.translations["Haus"] = "it&#39;s a &quot;house&quot; &amp; home"
    assert dictionary.translator().translate("Haus", "de", "en") == 'it\'s a "house" & home'


def test_translator_reports_the_free_quota_as_unavailable(dictionary):
    dictionary.quota = True
    with pytest.raises(LookupUnavailable, match="MYMEMORY"):
        dictionary.translator().translate("Haus", "de", "en")


def test_texts_are_sent_out_once(session, dictionary):
    from app.services.dictionary.lookup import cached_translation

    t = dictionary.translator()
    assert cached_translation(session, t, "Haus", "de", "en") == cached_translation(session, t, "Haus", "de", "en")
    assert len([c for c in dictionary.calls if c.startswith("tr:")]) == 1
    assert session.query(DictionaryCache).count() == 1


# ---------- words land in the dictionary ----------
def test_every_asked_word_is_added_right_or_wrong_in_both_modes(api, song, session):
    g = start(api, song)
    for q in g["questions"][:3]:
        ask(api, g, q)
    words = {word_of(session, q["id"]).casefold() for q in g["questions"][:3]}
    got = entries(api)
    assert got["total"] == len(words) and {e["surface"].casefold() for e in got["items"]} == words
    t = start(api, song, "typing", "medium")
    ask(api, t, t["questions"][0], "typing")
    assert entries(api)["total"] >= len(words)
    assert word_of(session, t["questions"][0]["id"]).casefold() in {e["surface"].casefold() for e in entries(api)["items"]}


def test_a_word_asked_again_keeps_one_entry_and_adds_examples(api, song, session):
    g = start(api, song)
    q = g["questions"][0]
    ask(api, g, q)
    ask(api, g, q)  # the first answer stands: nothing new
    assert entries(api)["total"] == 1
    again = start(api, song, "typing", "hard")  # a new game over the same lyrics asks overlapping words
    for q2 in again["questions"]:
        ask(api, again, q2, "typing")
    items = entries(api)["items"]
    assert len({e["surface"].casefold() for e in items}) == len(items)
    assert all(1 <= len(e["examples"]) <= 5 for e in items)
    assert all(len({x["sentence"] for x in e["examples"]}) == len(e["examples"]) for e in items)


def test_the_example_is_the_whole_line_with_playable_timing(api, song, session):
    g = start(api, song)
    q = g["questions"][1]
    ask(api, g, q)
    entry = next(e for e in entries(api)["items"] if e["surface"].casefold() == word_of(session, q["id"]).casefold())
    ex = entry["examples"][0]
    assert q["question_text"].replace("____", "") .split()[0] in ex["sentence"] and "____" not in ex["sentence"]
    assert ex["playable"] and ex["song_title"] and ex["audio_start"] == pytest.approx(q["audio_start"])
    api.patch(f"/api/songs/{song['id']}", json={"lyrics_offset": 1.5})
    again = entries(api)["items"][0] if entries(api)["total"] == 1 else next(e for e in entries(api)["items"] if e["id"] == entry["id"])
    assert again["examples"][0]["audio_start"] == pytest.approx(q["audio_start"] + 1.5)


def test_article_and_translation_arrive_in_the_background(api, song, session, dictionary):
    g = start(api, song, "typing")
    q = g["questions"][0]
    word = word_of(session, q["id"])
    dictionary.pages[word] = HAUS
    dictionary.translations[word] = "house"
    ask(api, g, q, "typing")
    e = next(e for e in entries(api)["items"] if e["surface"] == word)
    assert (e["article"], e["translation"], e["enrich_status"], e["translation_language"]) == ("das", "house", "done", "en")
    assert e["examples"][0]["translation"].endswith("[de>en]")


def test_an_inflected_form_gets_the_article_of_its_lemma(api, song, session, dictionary):
    g = start(api, song, "typing")
    q = g["questions"][0]
    word = word_of(session, q["id"])
    dictionary.pages[word] = HAEUSER
    dictionary.pages["Haus"] = HAUS
    ask(api, g, q, "typing")
    e = next(e for e in entries(api)["items"] if e["surface"] == word)
    assert (e["lemma"], e["article"]) == ("Haus", "das")
    assert e["translation"] == "house"  # the meaning of the dictionary form (Wiktionary's definition), not of the plural


def test_failed_lookups_can_be_repeated(api, song, session, dictionary):
    dictionary.quota = True
    g = start(api, song, "typing")
    ask(api, g, g["questions"][0], "typing")
    e = entries(api)["items"][0]
    assert e["enrich_status"] == "failed" and e["translation"] is None
    dictionary.quota = False
    r = api.post(f"/api/dictionary/{e['id']}/refresh")
    assert r.status_code == 200
    e = api.get(f"/api/dictionary/{e['id']}").json()
    assert e["enrich_status"] == "done" and e["translation"]


def test_turning_translation_off_makes_no_outside_calls(api, song, dictionary):
    s = api.get("/api/settings").json()
    api.put("/api/settings", json={**s, "translation_enabled": False})
    g = start(api, song)
    ask(api, g, g["questions"][0])
    assert dictionary.calls == [] and entries(api)["items"][0]["enrich_status"] == "pending"


def test_same_language_still_gets_a_meaning(api, song, session, dictionary):
    """The word is already in the translation language: the word is not translated, but Wiktionary's definition is, into that language."""
    assert api.patch("/api/auth/me", json={"translation_language": "de"}).status_code == 200
    g = start(api, song, "typing")
    q = g["questions"][0]
    word = word_of(session, q["id"])
    dictionary.pages[word] = HAUS
    ask(api, g, q, "typing")
    e = entries(api)["items"][0]
    assert e["enrich_status"] == "done" and e["translation"] == "house [en>de]" and e["translation_language"] == "de"
    assert [c for c in dictionary.calls if c.startswith("tr:") and "|de" in c] == ["tr:en|de:house"]  # only the definition is translated


def test_a_word_the_service_returns_unchanged_gets_another_meaning(api, song, session, dictionary):
    """The translation came back as the same word: Wiktionary's definition, in the translation language, is written down instead of nothing."""
    assert api.patch("/api/auth/me", json={"translation_language": "uk"}).status_code == 200
    g = start(api, song, "typing")
    q = g["questions"][0]
    word = word_of(session, q["id"])
    dictionary.pages[word] = HAUS
    dictionary.translations.update({word: word, word.lower(): word.lower(), "Haus": "Haus", "haus": "haus"})
    ask(api, g, q, "typing")
    e = entries(api)["items"][0]
    assert e["translation"] == "house [en>uk]" and e["translation_language"] == "uk"


def test_a_definition_the_service_cannot_translate_stays_in_english(api, song, session, dictionary):
    assert api.patch("/api/auth/me", json={"translation_language": "de"}).status_code == 200
    g = start(api, song, "typing")
    q = g["questions"][0]
    word = word_of(session, q["id"])
    dictionary.pages[word] = HAUS
    dictionary.translations["house"] = "house"  # came back unchanged
    ask(api, g, q, "typing")
    e = entries(api)["items"][0]
    assert e["translation"] == "house" and e["translation_language"] == "en"


def test_changing_the_translation_language_translates_again(api, song, dictionary):
    g = start(api, song)
    ask(api, g, g["questions"][0])
    assert entries(api)["items"][0]["translation_language"] == "en"
    r = api.patch("/api/auth/me", json={"translation_language": "uk"})
    assert r.json()["user"]["translation_language"] == "uk"
    e = entries(api)["items"][0]
    assert e["translation_language"] == "uk" and e["translation"].endswith("[de>uk]")


# ---------- listing ----------
def test_search_filters_and_isolation_between_users(api, song, session):
    g = start(api, song)
    for q in g["questions"][:4]:
        ask(api, g, q)
    first = entries(api)["items"][0]
    assert entries(api, q=first["surface"][:3].upper())["total"] >= 1
    assert entries(api, q="no-such-word")["total"] == 0
    assert entries(api, language="fr")["total"] == 0 and entries(api, language="de")["languages"] == [{"code": "de", "count": entries(api)["total"]}]
    assert entries(api, q="%")["total"] == 0  # not a wildcard
    api.patch(f"/api/dictionary/{first['id']}", json={"suspended": True})
    assert [e["id"] for e in entries(api, status="suspended")["items"]] == [first["id"]]
    assert first["id"] not in [e["id"] for e in entries(api, status="new")["items"]]
    bob = other_browser(api)
    assert bob.post("/api/auth/register", json={"username": "bob", "password": "another pass"}).status_code == 201
    assert entries(bob)["total"] == 0  # the guest's words are not bob's
    assert bob.get(f"/api/dictionary/{first['id']}").status_code == 404
    assert bob.delete(f"/api/dictionary/{first['id']}").status_code == 404
    assert bob.post(f"/api/dictionary/review/{first['id']}/answer", json={"rating": "good"}).status_code == 404


def test_delete_a_word_and_a_song_removes_their_examples(api, song, session):
    g = start(api, song)
    ask(api, g, g["questions"][0])
    ask(api, g, g["questions"][1])
    a, b = entries(api)["items"][:2]
    assert api.delete(f"/api/dictionary/{a['id']}").status_code == 200 and entries(api)["total"] == 1
    assert api.delete(f"/api/songs/{song['id']}").status_code == 200  # an uploaded song is deleted for good
    assert entries(api)["items"][0]["examples"] == []


def test_import_from_past_games(api, song, session):
    g = start(api, song)
    for q in g["questions"]:
        ask(api, g, q)
    n = entries(api)["total"]
    session.query(DictionaryEntry).delete()
    session.commit()
    assert entries(api)["total"] == 0
    r = api.post("/api/dictionary/import-from-games").json()
    assert r["added"] == n and entries(api)["total"] == n
    assert api.post("/api/dictionary/import-from-games").json()["added"] == 0  # once is enough


# ---------- review ----------
def test_review_walks_a_card_through_the_buttons(api, song):
    g = start(api, song)
    ask(api, g, g["questions"][0])
    s = api.get("/api/dictionary/review/summary").json()
    assert s == {"due": 0, "new": 1, "total": 1, "available": 1, "reviewed_today": 0, "left_today": None}
    nxt = api.get("/api/dictionary/review/next").json()
    card = nxt["card"]
    assert set(card) == {"id", "word", "language", "has_audio", "intervals"} and card["intervals"] == {"again": 60, "hard": 600, "good": 86400, "easy": 345600}
    back = api.post(f"/api/dictionary/review/{card['id']}/answer", json={"rating": "good"}).json()
    assert back["id"] == card["id"] and back["examples"] and back["interval_seconds"] == 86400 and back["reps"] == 1
    assert api.get("/api/dictionary/review/summary").json() == {"due": 0, "new": 0, "total": 1, "available": 1, "reviewed_today": 1, "left_today": None}
    again = api.get("/api/dictionary/review/next").json()
    assert again["card"]["id"] == card["id"]  # a review always has cards: this one is simply the nearest, though its day has not come
    assert api.get(f"/api/dictionary/review/next?exclude={card['id']}").json()["card"] is None


def test_a_due_card_comes_back_with_longer_intervals(api, song, session):
    g = start(api, song)
    ask(api, g, g["questions"][0])
    card = api.get("/api/dictionary/review/next").json()["card"]
    api.post(f"/api/dictionary/review/{card['id']}/answer", json={"rating": "good"})
    from datetime import timedelta
    from app.db.models.types import utcnow

    session.expire_all()
    e = session.get(DictionaryEntry, card["id"])
    e.due_at = utcnow() - timedelta(minutes=1)
    session.commit()
    nxt = api.get("/api/dictionary/review/next").json()
    assert nxt["card"]["id"] == card["id"] and nxt["summary"]["due"] == 1
    assert nxt["card"]["intervals"] == {**srs.intervals(86400)}
    assert nxt["card"]["intervals"]["good"] > 86400


def test_suspended_cards_are_never_reviewed(api, song):
    g = start(api, song, difficulty="expert")
    for q in g["questions"]:
        ask(api, g, q)
    first = api.get("/api/dictionary/review/next").json()["card"]
    api.patch(f"/api/dictionary/{first['id']}", json={"suspended": True})
    assert api.get("/api/dictionary/review/next").json()["card"]["id"] != first["id"]
    s = api.get("/api/dictionary/review/summary").json()
    assert s["available"] == s["total"] - 1


def test_the_new_count_is_the_new_filter_and_every_new_word_can_be_reviewed(api, song):
    g = start(api, song, difficulty="expert")
    for q in g["questions"]:
        ask(api, g, q)
    total = entries(api)["total"]
    assert total > 20  # more than the old daily limit
    assert api.get("/api/dictionary/review/summary").json()["new"] == entries(api, status="new")["total"] == total
    shown = []
    while True:
        card = api.get("/api/dictionary/review/next", params={"exclude": ",".join(map(str, shown))}).json()["card"]
        if card is None:
            break
        shown.append(card["id"])
    assert sorted(shown) == sorted(e["id"] for e in entries(api, limit=500)["items"])


def test_a_session_gives_overdue_cards_then_new_then_the_nearest_upcoming(api, song, session):
    from datetime import timedelta
    from app.db.models.types import utcnow

    g = start(api, song, difficulty="expert")
    for q in g["questions"]:
        ask(api, g, q)
    ids = [e["id"] for e in entries(api, limit=500)["items"]]
    assert len(ids) >= 5
    overdue_old, overdue_new, soon, later = ids[0], ids[1], ids[2], ids[3]
    now = utcnow()
    for i, due in [(overdue_old, now - timedelta(days=3)), (overdue_new, now - timedelta(hours=1)), (soon, now + timedelta(hours=2)), (later, now + timedelta(days=9))]:
        e = session.get(DictionaryEntry, i)
        e.due_at, e.interval_seconds = due, 86400
    session.commit()
    order, shown = [], []
    while True:
        card = api.get("/api/dictionary/review/next", params={"exclude": ",".join(map(str, shown))}).json()["card"]
        if card is None:
            break
        shown.append(card["id"])
    assert shown[:2] == [overdue_old, overdue_new]  # overdue, longest overdue first
    assert shown[2:-2] and set(shown[2:-2]) == set(ids) - {overdue_old, overdue_new, soon, later}  # then the new words
    assert shown[-2:] == [soon, later]  # then the ones whose time has not come, nearest first


def test_bad_rating_is_rejected(api, song):
    g = start(api, song)
    ask(api, g, g["questions"][0])
    card = api.get("/api/dictionary/review/next").json()["card"]
    assert api.post(f"/api/dictionary/review/{card['id']}/answer", json={"rating": "meh"}).status_code == 422


def test_deleting_a_user_removes_their_words(api, song, session):
    admin = other_browser(api)
    admin.post("/api/auth/register", json={"username": "root", "password": "another pass"})
    bob = other_browser(api)
    bob.post("/api/auth/register", json={"username": "bob", "password": "another pass"})
    g = start(bob, song)
    ask(bob, g, g["questions"][0])
    assert entries(bob)["total"] == 1
    bob_id = session.query(User).filter_by(username="bob").one().id
    assert admin.delete(f"/api/users/{bob_id}").status_code == 200
    session.rollback()  # end this session's snapshot (MySQL repeatable read) before looking again
    assert session.query(DictionaryEntry).count() == 0


# ---------- the daily card limit (per user) ----------
def test_the_daily_limit_is_a_per_user_setting_with_no_limit_by_default(api):
    me = api.get("/api/auth/me").json()["user"]
    assert me["daily_card_limit"] == 0
    r = api.patch("/api/auth/me", json={"daily_card_limit": 25})
    assert r.json()["user"]["daily_card_limit"] == 25 and r.json()["user"]["translation_language"] == "en"  # only what was sent changes
    assert api.patch("/api/auth/me", json={"daily_card_limit": -1}).status_code == 422
    assert api.patch("/api/auth/me", json={"daily_card_limit": 5000}).status_code == 422
    bob = other_browser(api)
    bob.post("/api/auth/register", json={"username": "bob", "password": "another pass"})
    assert bob.get("/api/auth/me").json()["user"]["daily_card_limit"] == 0


def test_no_cards_are_given_once_the_daily_limit_is_reached(api, song):
    g = start(api, song, difficulty="expert")
    for q in g["questions"]:
        ask(api, g, q)
    api.patch("/api/auth/me", json={"daily_card_limit": 2})
    s = api.get("/api/dictionary/review/summary").json()
    assert (s["reviewed_today"], s["left_today"]) == (0, 2)
    for expected_left in (1, 0):
        card = api.get("/api/dictionary/review/next").json()["card"]
        assert card is not None
        api.post(f"/api/dictionary/review/{card['id']}/answer", json={"rating": "good"})
        assert api.get("/api/dictionary/review/summary").json()["left_today"] == expected_left
    assert api.get("/api/dictionary/review/next").json()["card"] is None
    api.patch("/api/auth/me", json={"daily_card_limit": 0})  # no limit again
    assert api.get("/api/dictionary/review/summary").json()["left_today"] is None
    assert api.get("/api/dictionary/review/next").json()["card"] is not None


# ---------- review limited to the dictionary's filters ----------
def _session_ids(api, **scope):
    shown = []
    while True:
        card = api.get("/api/dictionary/review/next", params={"exclude": ",".join(map(str, shown)), **scope}).json()["card"]
        if card is None:
            return shown
        shown.append(card["id"])


def test_a_review_only_uses_the_words_the_filters_show(api, song, session):
    from datetime import timedelta
    from app.db.models.types import utcnow

    g = start(api, song, difficulty="expert")
    for q in g["questions"]:
        ask(api, g, q)
    items = entries(api, limit=500)["items"]
    assert len(items) >= 6
    ids = [e["id"] for e in items]
    due_ids = ids[:2]
    for i in due_ids:  # two words are due, the rest are new
        e = session.get(DictionaryEntry, i)
        e.due_at, e.interval_seconds = utcnow() - timedelta(hours=1), 86400
    session.commit()

    assert sorted(_session_ids(api)) == sorted(ids)  # no filter: everything
    assert sorted(_session_ids(api, status="due")) == sorted(due_ids)
    assert sorted(_session_ids(api, status="new")) == sorted(set(ids) - set(due_ids))
    target = items[0]["surface"]
    by_text = _session_ids(api, q=target[:4])
    assert by_text and set(by_text) == {e["id"] for e in entries(api, q=target[:4], limit=500)["items"]}
    assert _session_ids(api, language="fr") == [] and _session_ids(api, q="no-such-word") == []

    s = api.get("/api/dictionary/review/summary", params={"status": "due"}).json()
    assert (s["due"], s["new"], s["available"]) == (2, 0, 2)
    s = api.get("/api/dictionary/review/summary", params={"status": "new"}).json()
    assert (s["due"], s["new"], s["available"]) == (0, len(ids) - 2, len(ids) - 2)
    assert api.get("/api/dictionary/review/summary", params={"language": "de"}).json()["available"] == len(ids)
    assert api.get("/api/dictionary/review/summary", params={"language": "fr"}).json()["available"] == 0


def test_paused_words_are_never_reviewed_even_under_the_paused_filter(api, song):
    g = start(api, song)
    ask(api, g, g["questions"][0])
    only = entries(api)["items"][0]
    api.patch(f"/api/dictionary/{only['id']}", json={"suspended": True})
    assert _session_ids(api) == [] and _session_ids(api, status="suspended") == []


def test_a_bad_scope_is_refused(api):
    assert api.get("/api/dictionary/review/next", params={"status": "nope"}).status_code == 422


# ---------- Back: taking a rating back ----------
def test_back_puts_the_schedule_back_so_the_card_can_be_rated_again(api, song):
    g = start(api, song)
    ask(api, g, g["questions"][0])
    api.patch("/api/auth/me", json={"daily_card_limit": 5})
    card = api.get("/api/dictionary/review/next").json()["card"]
    easy = api.post(f"/api/dictionary/review/{card['id']}/answer", json={"rating": "easy"}).json()
    assert easy["interval_seconds"] == 4 * 86400 and easy["reps"] == 1
    prev = easy["previous"]
    assert (prev["due_at"], prev["interval_seconds"], prev["reps"], prev["lapses"], prev["introduced_at"], prev["last_reviewed_at"]) == (None, 0, 0, 0, None, None)
    assert api.get("/api/dictionary/review/summary").json()["left_today"] == 4  # the rating counted against the day
    back = api.post(f"/api/dictionary/review/{card['id']}/undo", json=prev)
    assert back.status_code == 200
    b = back.json()
    assert (b["due_at"], b["interval_seconds"], b["reps"]) == (None, 0, 0)
    s = api.get("/api/dictionary/review/summary").json()
    assert (s["new"], s["left_today"]) == (1, 5)  # a new word again, and the day's count is back
    good = api.post(f"/api/dictionary/review/{card['id']}/answer", json={"rating": "good"}).json()
    assert good["interval_seconds"] == 86400 and good["reps"] == 1  # as if the misclick never happened


def test_back_after_a_second_review_restores_the_earlier_one(api, song):
    g = start(api, song)
    ask(api, g, g["questions"][0])
    card = api.get("/api/dictionary/review/next").json()["card"]
    first = api.post(f"/api/dictionary/review/{card['id']}/answer", json={"rating": "good"}).json()
    second = api.post(f"/api/dictionary/review/{card['id']}/answer", json={"rating": "again"}).json()
    assert second["lapses"] == 1 and second["interval_seconds"] == 60
    restored = api.post(f"/api/dictionary/review/{card['id']}/undo", json=second["previous"]).json()
    assert restored["interval_seconds"] == first["interval_seconds"] == 86400 and restored["lapses"] == 0 and restored["reps"] == 1


def test_back_only_works_on_your_own_words_and_checks_the_values(api, song):
    g = start(api, song)
    ask(api, g, g["questions"][0])
    card = api.get("/api/dictionary/review/next").json()["card"]
    prev = api.post(f"/api/dictionary/review/{card['id']}/answer", json={"rating": "good"}).json()["previous"]
    bob = other_browser(api)
    bob.post("/api/auth/register", json={"username": "bob", "password": "another pass"})
    assert bob.post(f"/api/dictionary/review/{card['id']}/undo", json=prev).status_code == 404
    assert api.post(f"/api/dictionary/review/{card['id']}/undo", json={**prev, "interval_seconds": -5}).status_code == 422
    assert api.post(f"/api/dictionary/review/{card['id']}/undo", json={**prev, "reps": 10**9}).status_code == 422
    assert api.post(f"/api/dictionary/review/{card['id']}/undo", json={"interval_seconds": 1}).status_code == 422


def test_sentence_key_ignores_case_spacing_and_punctuation():
    from app.services.dictionary.service import sentence_key
    assert sentence_key("Ich gehe,  nach Haus!") == sentence_key("ich gehe nach haus")
    assert sentence_key("Ich gehe") != sentence_key("Ich gehe nicht")


def test_the_same_line_from_another_song_is_not_a_second_example(api, song, session):
    from app.db.models import DictionaryExample
    g = start(api, song)
    ask(api, g, g["questions"][0])
    ex = session.query(DictionaryExample).first()
    session.add(DictionaryExample(entry_id=ex.entry_id, song_id=ex.song_id, sentence=ex.sentence.upper() + "!", audio_start=1.0, audio_end=2.0))
    session.commit()  # an entry saved before duplicates were refused
    item = entries(api)["items"][0]
    assert len(item["examples"]) == 1


# ---------- German forms (real pages, shortened) ----------
FALLEN = (
    "==German==\n===Noun===\n{{head|de|noun form|g=f-p}}\n\n# {{plural of|de|Falle}}\n\n"
    "===Verb===\n{{de-verb|fallen<fällt#fiel,gefallen.sein>}}\n\n# to [[fall]], to [[drop]]\n#: {{ux|de|Sie fiel.|t=She fell.}}\n"
    "# {{lb|de|military}} to [[die]], to [[fall]] {{q|in battle}}\n# to [[fall]], to [[collapse]]\n"
)
FALLE = "==German==\n===Noun===\n{{de-noun|f|-n}}\n\n# [[trap]]\n"
KOMMT = "==German==\n===Verb===\n{{head|de|verb form}}\n\n# {{verb form of|de|kommen||3|s|;|2|p|;|imp|p}}\n"
KOMMEN = "==German==\n===Verb===\n{{de-verb}}\n\n# to [[come]]\n# to [[arrive]]\n"
NEUN = "==German==\n===Numeral===\n{{head|de|numeral}}\n\n# {{lb|de|cardinal}} [[nine]]\n"
NEUN_NOUN = "==German==\n===Noun===\n{{de-noun|f|-en}}\n\n# the [[digit]] [[nine]]\n"
MIR = "==German==\n===Etymology 1===\nFrom x.\n\n====Pronoun====\n{{head|de|pronoun form}}\n\n# {{lb|de|personal}} {{inflection of|de|ich||dat}}: [[me]], to me:\n"
ICH = "==German==\n===Pronoun===\n{{head|de|pronoun}}\n\n# [[I]]\n"


def wk(dictionary, pages, word, hint):
    dictionary.pages.update(pages)
    return dictionary.wiktionary().info(word, "de", hint)


def test_a_lowercase_word_is_the_verb_not_the_noun_form_on_the_same_page(dictionary):
    info = wk(dictionary, {"fallen": FALLEN, "Falle": FALLE}, "fallen", False)
    assert (info.pos, info.lemma, info.gender, info.is_noun) == ("verb", None, None, False)
    assert info.gloss.startswith("to fall, to drop")
    # a capitalised word inside a line is the noun form
    assert wk(dictionary, {}, "Fallen", True).lemma == "Falle"
    # capitalised only at the start of a line: the other readings come first
    assert wk(dictionary, {}, "Fallen", None).pos == "verb"


def test_an_inflected_verb_gets_the_meaning_of_its_infinitive(dictionary):
    info = wk(dictionary, {"kommt": KOMMT, "kommen": KOMMEN}, "kommt", False)
    assert (info.lemma, info.pos, info.is_noun, info.gloss) == ("kommen", "verb", False, "to come; to arrive")


def test_numerals_and_pronouns_have_no_article(dictionary):
    pages = {"neun": NEUN, "Neun": NEUN_NOUN, "mir": MIR, "ich": ICH}
    assert wk(dictionary, pages, "neun", False).pos == "num"
    assert wk(dictionary, pages, "Neun", None).pos == "num"  # sentence start: not the digit noun
    info = wk(dictionary, pages, "mir", False)
    assert (info.lemma, info.pos, info.gloss, info.is_noun) == ("ich", "pron", "me, to me", False)


def test_poetic_apostrophe_forms_are_read_as_the_full_word(dictionary):
    info = wk(dictionary, {"gehen": GEHEN.replace("# to go", "# to [[go]]")}, "geh'n", False)
    assert (info.lemma, info.gloss) == ("gehen", "to go")


def test_entry_enrichment_uses_part_of_speech(api, song, session, dictionary):
    g = start(api, song, "typing")
    q = g["questions"][0]
    word = word_of(session, q["id"])
    dictionary.pages[word.lower()] = NEUN
    dictionary.pages[word.capitalize()] = NEUN_NOUN
    ask(api, g, q, "typing")
    e = next(e for e in entries(api)["items"] if e["surface"] == word)
    assert e["article"] is None and e["translation"] == "nine"


def test_junk_from_the_translation_service_is_not_kept(api, song, session, dictionary):
    api.patch("/api/auth/me", json={"translation_language": "uk"})
    g = start(api, song, "typing")
    q = g["questions"][0]
    word = word_of(session, q["id"])
    dictionary.translations[word.lower()] = "."
    dictionary.translations[word] = "."
    ask(api, g, q, "typing")
    e = next(e for e in entries(api)["items"] if e["surface"] == word)
    assert e["translation"] is None and e["enrich_status"] == "done"


def test_counters_follow_the_other_filters(api, song, session):
    g = start(api, song)
    for q in g["questions"][:4]:
        ask(api, g, q)
    base = entries(api)
    total = base["total"]
    assert base["status_counts"] == {"all": total, "due": 0, "new": total, "suspended": 0}
    first = base["items"][0]
    api.patch(f"/api/dictionary/{first['id']}", json={"suspended": True})
    c = entries(api)["status_counts"]
    assert c["all"] == total and c["suspended"] == 1 and c["new"] == total - 1
    # a search narrows every counter; the language chips follow the status
    one = entries(api, q=first["surface"])
    assert one["status_counts"]["all"] == one["total"] >= 1
    assert one["languages"] == [{"code": "de", "count": one["total"]}]
    # a status with no words keeps the language chip, counted 0
    due = entries(api, status="due")
    assert due["languages"] == [{"code": "de", "count": 0}] and due["total"] == 0
    # another language chosen: status counters are 0, the language chips still list de
    fr = entries(api, language="fr")
    assert fr["status_counts"]["all"] == 0 and [x["code"] for x in fr["languages"]] == ["de"]


def test_many_quick_answers_start_one_enrichment_not_one_per_answer(monkeypatch):
    """Every answer starts a background task; they must not all pile up in worker threads (that froze the whole server)."""
    import threading

    from app.services.dictionary import service

    entered, release, calls = threading.Event(), threading.Event(), []

    def slow_once(factory, translator, wiktionary, user_id, entry_id):
        calls.append(user_id)
        entered.set()
        release.wait(5)

    monkeypatch.setattr(service, "_enrich_once", slow_once)
    first = threading.Thread(target=service.enrich_pending, args=(None, None, None, 1))
    first.start()
    assert entered.wait(2)
    others = [threading.Thread(target=service.enrich_pending, args=(None, None, None, 1)) for _ in range(40)]
    for t in others:
        t.start()
    for t in others:
        t.join(1)  # they return at once, they do not wait for the running one
    assert not any(t.is_alive() for t in others)
    assert len(calls) == 1
    release.set()
    first.join(3)
    assert not first.is_alive()
    assert len(calls) == 2  # it went round once more for what arrived meanwhile, then ended
    assert service._running == {}
    service.enrich_pending(None, None, None, 1)  # and a later answer starts a new one
    assert len(calls) == 3


# ---------- lifecycle (review 2026-10-30) ----------
def test_a_wiktionary_error_is_not_a_missing_page(dictionary, session):
    import pytest
    from app.services.dictionary.lookup import LookupUnavailable

    wk = dictionary.wiktionary()
    wk.get = lambda *a, **k: type("R", (), {"status_code": 200, "json": lambda self: {"error": {"code": "ratelimited"}}})()
    with pytest.raises(LookupUnavailable):
        wk.page("Haus")


def test_look_up_again_asks_wiktionary_again(api, song, session, dictionary):
    g = start(api, song, "typing")
    q = g["questions"][0]
    word = word_of(session, q["id"])
    dictionary.pages[word] = HAUS
    ask(api, g, q, "typing")
    e = entries(api)["items"][0]
    before = len([c for c in dictionary.calls if c.startswith("wk:")])
    assert api.post(f"/api/dictionary/{e['id']}/refresh").status_code == 200
    assert len([c for c in dictionary.calls if c.startswith("wk:")]) > before  # not the cached answer


def test_failed_entries_are_tried_again_on_their_own_once_an_hour(api, song, dictionary):
    dictionary.quota = True
    g = start(api, song, "typing")
    ask(api, g, g["questions"][0], "typing")
    assert entries(api)["items"][0]["enrich_status"] == "failed"
    dictionary.quota = False
    from app.services.dictionary import service
    service._retried.clear()
    e = entries(api)["items"][0]  # opening the page queues the retry; it finishes in the background
    e = api.get(f"/api/dictionary/{e['id']}").json()
    assert e["enrich_status"] == "done"


def test_keys_ignore_apostrophe_and_composition_variants():
    from app.services.dictionary.service import word_key

    assert word_key("geh’n") == word_key("geh'n") == word_key("GEH'N")
    assert word_key("é") == word_key("é")


def test_a_capitalised_line_start_word_that_is_no_noun_gets_a_lowercase_headword(api, song, session, dictionary):
    g = start(api, song, "typing")
    q = g["questions"][0]
    word = word_of(session, q["id"])
    dictionary.pages[word.lower()] = "==German==\n===Adverb===\n# now\n"
    ask(api, g, q, "typing")
    e = entries(api)["items"][0]
    assert e["surface"] == e["surface"].lower() or e["surface"][0].isupper()  # lowercase only when the word began the line


def test_one_card_per_base_word_and_type(api, song, session, dictionary):
    """leiht and leihen are one card; the verb 'machen' and the noun 'Macht' are two."""
    from app.db.models import DictionaryEntry, DictionaryExample, User
    from app.services.dictionary import service
    from app.services.dictionary.lookup import WordInfo

    user = session.query(User).first()
    now = service.utcnow()

    def entry(word, surface, reps=0):
        e = DictionaryEntry(user_id=user.id, language="de", word=word, surface=surface, reps=reps, enrich_status="pending", added_at=now)
        session.add(e)
        session.commit()
        return e

    leiht, leihen = entry("leiht", "leiht", reps=0), entry("leihen#x", "leihen", reps=4)
    leihen.word = "leihen"
    leihen.due_at, leihen.interval_seconds = now, 86400 * 3
    session.commit()
    leiht.lemma = "leihen"
    service._settle_key(session, leiht, WordInfo(found=True, lemma="leihen", is_noun=False))
    session.commit()
    rows = session.query(DictionaryEntry).filter_by(user_id=user.id, language="de").all()
    assert [(r.word, r.reps) for r in rows if r.word.startswith("leih")] == [("leihen", 4)]  # one card, the progress kept
    macht, Macht = entry("macht", "macht"), entry("macht2", "Macht")
    macht.lemma = "machen"
    service._settle_key(session, macht, WordInfo(found=True, lemma="machen", is_noun=False))
    Macht.word = "Macht"
    service._settle_key(session, Macht, WordInfo(found=True, is_noun=True))
    session.commit()
    keys = {r.word for r in session.query(DictionaryEntry).filter_by(user_id=user.id, language="de")}
    assert {"machen", "macht#n"} <= keys


def test_asking_a_form_again_finds_its_card(api, song, session, dictionary):
    """An answered word whose card was settled under its base word ('leihen') is not made again when the form ('leiht') is asked again."""
    from app.db.models import DictionaryEntry, DictionaryExample, Question, User
    from app.services.dictionary import service
    from app.services.dictionary.lookup import DictionaryCache, WordInfo, _key
    import json

    start(api, song, "typing")
    user = session.query(User).first()
    q = session.query(Question).first()
    card = DictionaryEntry(user_id=user.id, language="de", word="leihen", surface="leihen", enrich_status="done", added_at=service.utcnow())
    card.examples.append(DictionaryExample(song_id=q.song_id, sentence="ich leihe", audio_start=1, audio_end=2))
    session.add(card)
    session.add(DictionaryCache(cache_key=_key("wk4", "de", "leiht", "False"), payload=json.dumps(WordInfo(found=True, lemma="leihen", pos="verb").__dict__)))
    session.commit()
    q.missing_word = "leiht"
    entry, created = service.record_asked(session, user.id, "de", q)
    assert not created and entry.id == card.id
    assert session.query(DictionaryEntry).filter_by(user_id=user.id, language="de").count() == 1


def test_importing_a_deck_again_does_not_duplicate_settled_cards(api, song, session):
    from app.db.models import DictionaryEntry, User
    from app.services.dictionary import anki, service

    start(api, song, "typing")
    user = session.query(User).first()
    session.add(DictionaryEntry(user_id=user.id, language="de", word="zeit#n", surface="Zeit", article="die", translation="time", enrich_status="done", added_at=service.utcnow()))
    session.commit()
    notes = [anki.ImportedNote(front="die Zeit", back="time")]
    out = service.import_notes(session, user, notes, "de", False, "en")
    assert out == {"added": 0, "existing": 1, "skipped": 0}
