from helpers import MODEL, reply, sample, summit_payload, text, tool_use

from studio import extract, llm, pdf
from studio.extract import QuoteOut

PARSED = pdf.parse(sample("dev-05"))


def run():
    return extract.extract(PARSED, "summit.pdf", MODEL)


def good_reply(cost=0.002):
    return reply([tool_use("record_quote", summit_payload(PARSED), "q1")], cost)


def test_a_valid_record_quote_call_gives_an_output(script):
    fake = script([good_reply()])
    result = run()
    assert isinstance(result.output, QuoteOut)
    assert result.error is None
    assert [o.option_name for o in result.output.options] == ["Base", "Enhanced"]
    assert (result.attempts, result.cost_usd, len(fake.calls)) == (1, 0.002, 1)


def test_the_request_carries_the_numbered_text_and_only_the_record_tool(script):
    fake = script([good_reply()])
    run()
    call = fake.calls[0]
    assert "p1L6: Annual Premium $21,500.00 $27,900.00" in call["messages"][0]["content"][0]["text"]
    assert [t["name"] for t in call["tools"]] == ["record_quote"]
    assert call["model"] == MODEL


def test_raw_replies_are_kept_for_the_record(script):
    script([good_reply()])
    assert run().replies[0]["content"][0]["name"] == "record_quote"


def test_missing_tool_call_gets_one_repair_turn(script):
    fake = script([reply([text("Here are the numbers.")]), good_reply()])
    result = run()
    assert result.output is not None
    assert result.attempts == 2
    repair = fake.calls[1]["messages"][-1]
    assert repair["role"] == "user"
    assert "record_quote" in repair["content"][0]["text"]


def test_still_no_tool_call_after_the_repair_is_an_error(script):
    script([reply([text("no")], 0.001), reply([text("still no")], 0.001)])
    result = run()
    assert result.output is None
    assert "without calling record_quote" in result.error
    assert (result.attempts, result.cost_usd) == (2, 0.002)


def test_schema_error_is_sent_back_as_an_error_tool_result(script):
    bad = reply([tool_use("record_quote", {"options": "not a list"}, "bad1")])
    fake = script([bad, good_reply()])
    result = run()
    assert result.output is not None
    assert result.attempts == 2
    answer = fake.calls[1]["messages"][-1]["content"][0]
    assert (answer["type"], answer["tool_use_id"], answer["is_error"]) == ("tool_result", "bad1", True)
    assert "Schema errors" in answer["content"]


def test_two_schema_errors_end_in_an_error(script):
    bad = reply([tool_use("record_quote", {})])
    script([bad, bad])
    result = run()
    assert result.output is None
    assert "did not match the schema" in result.error


def test_a_model_error_becomes_an_error_result(script):
    script([llm.ModelError("The model is not available.")])
    result = run()
    assert (result.output, result.error, result.cost_usd, result.attempts) == (
        None,
        "The model is not available.",
        0,
        1,
    )


def test_a_model_error_on_the_repair_keeps_the_first_cost(script):
    script([reply([text("no")], 0.003), llm.ModelError("refused")])
    result = run()
    assert (result.error, result.cost_usd, result.attempts) == ("refused", 0.003, 2)


def test_prompt_hash_is_short_and_stable():
    assert extract.prompt_hash() == extract.prompt_hash()
    assert len(extract.prompt_hash()) == 12
