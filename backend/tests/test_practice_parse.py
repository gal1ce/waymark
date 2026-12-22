"""Which chat messages count as a request for a practice test."""
from __future__ import annotations

from app import practice

ASK_POPUP = """[from the Tests page]
> Question 9 · Combining like terms with rational coefficients
> Combine like terms to create an equivalent expression.
> Enter any coefficients as simplified proper or improper fractions or integers.

ben 1/6a - 1/6 = a diye yapmıştım. neden olmuyor ki?"""


def test_quoted_page_text_is_not_a_test_request():
    # "Tests page" + "create" in the quote used to start Practice test #1 instead of answering
    assert practice.parse(ASK_POPUP, []) == []
    assert practice.parse("[from the Tests page]\n> make a test about vectors\n\n[no question typed: explain the quoted part]", []) == []


def test_typed_request_still_counts():
    assert practice.parse("[from the Tests page]\n> Question 9\n\nbana bir test hazırla", []) != []
    assert practice.parse("make a practice test", []) != []


def test_question_about_own_next_step_is_not_a_request():
    # asked under a Zetamac task; the app wrote Practice test #2 instead of answering
    for q in ("ne yapıcam anlamadım. pracitce set'e basıp test mi olusturcam? yoksa bir siteye girmem mi gerekiyor?",
              "practice set'e basıp test mi oluşturacağım?", "test oluşturmam mı gerekiyor?", "nasıl test oluştururum?",
              "test mi hazırlayayım?", "testi nereden oluşturabilir miyim?", "test oluşturma, sadece anlat",
              "should I make a test for this?", "how do I create a quiz?", "don't make a test, just explain"):
        assert practice.parse(q, []) == [], q


def test_requests_with_a_question_mark_still_count():
    for q in ("bana bir test hazırlar mısın?", "trigonometriden test oluşturur musun?", "test hazırla",
              "bir test oluştur", "ne yapacağımı bilmiyorum, bana bir test hazırla", "test hazırlayabilir misin?",
              "can you make a quiz on vectors?", "make me a test", "test oluşturmanı istiyorum"):
        assert practice.parse(q, []) != [], q
