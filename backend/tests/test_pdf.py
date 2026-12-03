from helpers import sample

from studio import pdf


def test_lines_have_sequential_ids_and_text():
    page = pdf.parse(sample("dev-05")).pages[0]
    assert [line.id for line in page.lines][:3] == ["p1L1", "p1L2", "p1L3"]
    assert page.lines[0].text == "Summit Ridge Underwriters"
    assert page.lines[5].text == "Annual Premium $21,500.00 $27,900.00"


def test_second_page_lines_use_page_two_ids():
    page = pdf.parse(sample("dev-05")).pages[1]
    assert page.number == 2
    assert all(line.id.startswith("p2L") for line in page.lines)


def test_boxes_are_inside_the_page():
    for page in pdf.parse(sample("dev-05")).pages:
        for line in page.lines:
            x0, top, x1, bottom = line.bbox
            assert 0 <= x0 < x1 <= page.width
            assert 0 <= top < bottom <= page.height


def test_sha256_is_the_file_hash():
    import hashlib

    path = sample("dev-05")
    assert pdf.parse(path).sha256 == hashlib.sha256(path.read_bytes()).hexdigest()


def test_line_lookup():
    parsed = pdf.parse(sample("dev-05"))
    assert parsed.line("p2L9").text.startswith("Total Payable")
    assert parsed.line("p2L99") is None
    assert parsed.line("p9L1") is None
    assert parsed.line("nonsense") is None


def test_page_of():
    assert pdf.page_of("p2L14") == 2
    assert pdf.page_of("p12L1") == 12
    assert pdf.page_of("L14") is None
    assert pdf.page_of("") is None


def test_image_page_has_no_lines():
    parsed = pdf.parse(sample("dev-07"))
    assert parsed.pages[0].has_text
    assert not parsed.pages[1].has_text
    assert parsed.pages[1].lines == []


def test_numbered_text_marks_the_image_page():
    text = pdf.numbered_text(pdf.parse(sample("dev-07")), "tidewater.pdf")
    assert text.startswith("Document: tidewater.pdf")
    assert "p1L1: Tidewater Insurance" in text
    page_two = text.split("--- page 2 ---")[1]
    assert "no text layer" in page_two
    assert "p2L" not in page_two


def test_render_png_gives_a_png():
    assert pdf.render_png(sample("dev-05"), 1).startswith(b"\x89PNG")
