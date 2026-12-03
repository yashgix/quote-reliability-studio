import pytest
from helpers import MODEL, sample

from studio import actions, store


@pytest.fixture
def account(client):
    return client.post("/api/accounts", json={"name": "Pinecrest"}).json()


def upload(client, account_id, packet="dev-05", name=None, filename=None):
    path = sample(packet, name)
    files = [("files", (filename or path.name, path.read_bytes(), "application/pdf"))]
    return client.post(f"/api/accounts/{account_id}/documents", files=files)


@pytest.fixture
def uploaded(client, account):
    return upload(client, account["id"]).json()[0]


# health


def test_health_without_a_key_says_so_plainly(client):
    body = client.get("/api/health").json()["model_access"]
    assert body["ok"] is False
    assert "No API key is set" in body["problem"]
    assert (body["spent_usd"], body["total_cap_usd"], body["run_cap_usd"]) == (0, 5.0, 1.5)


def test_health_lists_the_three_models(client):
    models = client.get("/api/health").json()["models"]
    assert [m["id"] for m in models] == ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"]
    assert models[0]["selected_for"] == ["extraction"]


def test_health_with_a_key_is_ready_and_never_shows_it(client, api_key):
    response = client.get("/api/health")
    assert response.json()["model_access"]["ok"] is True
    assert "test-key-not-real" not in response.text


def test_health_with_an_unreadable_cap_says_so(client, api_key, monkeypatch):
    monkeypatch.setenv("STUDIO_TOTAL_CAP_USD", "lots")
    body = client.get("/api/health").json()["model_access"]
    assert body["ok"] is False and "STUDIO_TOTAL_CAP_USD" in body["problem"]


# accounts


def test_create_account(client):
    body = client.post("/api/accounts", json={"name": "  Pinecrest  "}).json()
    assert (body["name"], body["origin"], body["documents"], body["latest_run"], body["open_flags"]) == (
        "Pinecrest",
        "upload",
        [],
        None,
        0,
    )


def test_an_account_needs_a_name(client):
    assert client.post("/api/accounts", json={"name": "   "}).status_code == 400


def test_accounts_are_listed_newest_first(client, account):
    client.post("/api/accounts", json={"name": "Second"})
    assert [a["name"] for a in client.get("/api/accounts").json()] == ["Second", "Pinecrest"]


def test_an_unknown_account_is_a_404(client):
    response = client.get("/api/accounts/99")
    assert (response.status_code, response.json()) == (404, {"detail": "No such account."})


# documents


def test_upload_a_dev_pdf(client, account):
    docs = upload(client, account["id"]).json()
    assert len(docs) == 1
    assert (docs[0]["filename"], docs[0]["page_count"], docs[0]["text_ok"], docs[0]["problem"]) == (
        "summit-ridge-Q-41007.pdf",
        2,
        True,
        None,
    )
    assert len(docs[0]["pages"]) == 2
    assert client.get(f"/api/accounts/{account['id']}").json()["documents"][0]["id"] == docs[0]["id"]


def test_upload_of_a_non_pdf_is_a_400(client, account):
    response = client.post(
        f"/api/accounts/{account['id']}/documents", files=[("files", ("notes.txt", b"hi", "text/plain"))]
    )
    assert response.status_code == 400
    assert "notes.txt is not a PDF" in response.json()["detail"]


def test_upload_of_a_broken_pdf_is_kept_with_a_problem(client, account):
    files = [("files", ("broken.pdf", b"%PDF-1.4 nope", "application/pdf"))]
    docs = client.post(f"/api/accounts/{account['id']}/documents", files=files).json()
    assert (docs[0]["text_ok"], docs[0]["page_count"]) == (False, 0)
    assert "Not a readable PDF" in docs[0]["problem"]


def test_upload_with_a_page_without_text_says_which(client, account):
    doc = upload(client, account["id"], "dev-07").json()[0]
    assert doc["text_ok"] is True
    assert "Page 2 has no text layer" in doc["problem"]


def test_upload_to_an_unknown_account_is_a_404(client):
    assert upload(client, 99).status_code == 404


def test_a_page_renders_as_png(client, uploaded):
    response = client.get(f"/api/documents/{uploaded['id']}/pages/1.png")
    assert response.status_code == 200
    assert response.headers["content-type"] == "image/png"
    assert response.content.startswith(b"\x89PNG")


def test_a_page_outside_the_document_is_a_404(client, uploaded):
    assert client.get(f"/api/documents/{uploaded['id']}/pages/3.png").status_code == 404
    assert client.get("/api/documents/99/pages/1.png").status_code == 404


def test_lines_of_a_page(client, uploaded):
    lines = client.get(f"/api/documents/{uploaded['id']}/lines", params={"page": 2}).json()
    assert lines[0]["id"] == "p2L1"
    assert {"id", "page", "text", "bbox"} == set(lines[0])
    assert lines[0]["page"] == 2
    assert len(lines[0]["bbox"]) == 4


def test_lines_of_a_page_without_text_are_empty(client, account):
    doc = upload(client, account["id"], "dev-07").json()[0]
    assert client.get(f"/api/documents/{doc['id']}/lines", params={"page": 2}).json() == []
    assert client.get(f"/api/documents/{doc['id']}/lines", params={"page": 1}).json() != []


def test_lines_outside_the_page_range_are_empty(client, uploaded):
    assert client.get(f"/api/documents/{uploaded['id']}/lines", params={"page": 7}).json() == []


# extraction


def test_extract_without_a_key_is_a_503(client, account, uploaded):
    response = client.post(f"/api/accounts/{account['id']}/extract", json={})
    assert response.status_code == 503
    assert "No API key is set" in response.json()["detail"]


def test_extract_without_a_document_is_a_400(client, account):
    assert client.post(f"/api/accounts/{account['id']}/extract", json={}).status_code == 400


def test_extract_with_an_unknown_model_is_a_400(client, account, uploaded, api_key):
    assert client.post(f"/api/accounts/{account['id']}/extract", json={"model": "gpt"}).status_code == 400


def test_extract_while_a_run_is_going_is_a_409(client, account, uploaded):
    store.insert("runs", account_id=account["id"], model=MODEL, prompt_version="v", status="running", started_at="t")
    assert client.post(f"/api/accounts/{account['id']}/extract", json={}).status_code == 409


def test_values_are_empty_before_a_run(client, account, uploaded):
    assert client.get(f"/api/accounts/{account['id']}/values").json() == []


def test_values_come_from_the_latest_done_run(client, seeded):
    values = client.get(f"/api/accounts/{seeded.account_id}/values").json()
    assert len(values) == 12
    premium = next(v for v in values if (v["option_name"], v["field"]) == ("Base", "premium"))
    assert premium["status"] == "verified"
    assert premium["value_cents"] == 2_150_000
    assert premium["evidence"]["line_id"] == "p1L6"
    assert premium["evidence"]["page"] == 1
    assert len(premium["evidence"]["bbox"]) == 4


def test_a_run_can_be_read_back(client, seeded):
    run = client.get(f"/api/runs/{seeded.run_id}").json()
    assert (run["status"], run["recorded"], run["model"]) == ("done", False, MODEL)
    assert client.get("/api/runs/99").status_code == 404


# decisions


def test_a_refused_correction_is_a_422_with_detail(client, seeded_wrong):
    value_id = seeded_wrong.value("Base", "each_occurrence")["id"]
    response = client.post(
        f"/api/values/{value_id}/decision", json={"action": "corrected", "value_text": "$2,000,000", "line_id": "p1L8"}
    )
    assert response.status_code == 422
    assert "does not hold up" in response.json()["detail"]


def test_an_accepted_correction_returns_the_decision_and_the_case(client, seeded_wrong):
    value_id = seeded_wrong.value("Base", "each_occurrence")["id"]
    body = client.post(
        f"/api/values/{value_id}/decision", json={"action": "corrected", "value_text": "$1,000,000", "line_id": "p1L7"}
    ).json()
    assert body["action"] == "corrected"
    assert body["evidence"]["line_id"] == "p1L7"
    assert body["regression_case"]["expected_cents"] == 100_000_000
    assert client.get("/api/regressions").json()[0]["id"] == body["regression_case"]["id"]


def test_the_value_shows_its_decision_afterwards(client, seeded):
    value_id = seeded.value("Base", "premium")["id"]
    client.post(f"/api/values/{value_id}/decision", json={"action": "approved"})
    values = client.get(f"/api/accounts/{seeded.account_id}/values").json()
    assert next(v for v in values if v["id"] == value_id)["decision"]["action"] == "approved"


def test_a_decision_on_an_unknown_value_is_a_404(client):
    assert client.post("/api/values/99/decision", json={"action": "approved"}).status_code == 404


# investigations


def test_an_investigation_needs_exactly_one_of_value_or_complaint(client, account):
    both = {"account_id": account["id"], "value_id": 1, "complaint": "wrong"}
    neither = {"account_id": account["id"]}
    blank = {"account_id": account["id"], "complaint": "   "}
    for body in (both, neither, blank):
        assert client.post("/api/investigations", json=body).status_code == 400


def test_an_investigation_of_an_unknown_account_is_a_404(client):
    assert client.post("/api/investigations", json={"account_id": 9, "complaint": "x"}).status_code == 404


def test_an_investigation_needs_an_extraction_first(client, account):
    response = client.post("/api/investigations", json={"account_id": account["id"], "complaint": "wrong"})
    assert (response.status_code, "extraction" in response.json()["detail"]) == (400, True)


def test_an_investigation_without_a_key_is_a_503(client, seeded):
    response = client.post("/api/investigations", json={"account_id": seeded.account_id, "complaint": "wrong"})
    assert response.status_code == 503


def running_investigation(seeded):
    return store.insert(
        "investigations",
        account_id=seeded.account_id,
        complaint="c",
        simulated=0,
        model=MODEL,
        status="running",
        document_hashes={},
        created_at=store.now(),
    )


def test_cancel_marks_a_running_investigation_as_cancelling(client, seeded):
    inv_id = running_investigation(seeded)
    assert client.post(f"/api/investigations/{inv_id}/cancel").json()["status"] == "cancelling"


def test_investigations_can_be_listed_by_account(client, seeded):
    running_investigation(seeded)
    assert len(client.get("/api/investigations", params={"account_id": seeded.account_id}).json()) == 1
    assert client.get("/api/investigations", params={"account_id": 99}).json() == []


def test_reject_twice_is_a_409(client, seeded):
    inv_id = running_investigation(seeded)
    store.update("investigations", inv_id, status="done")  # a running one cannot be rejected at all
    assert client.post(f"/api/investigations/{inv_id}/reject", json={"note": "no"}).json()["review"] == "rejected"
    assert client.post(f"/api/investigations/{inv_id}/reject", json={}).status_code == 409


def test_approve_of_a_running_investigation_is_a_409(client, seeded):
    inv_id = running_investigation(seeded)
    assert client.post(f"/api/investigations/{inv_id}/approve", json={}).status_code == 409


def test_an_unknown_investigation_is_a_404(client):
    assert client.get("/api/investigations/9").status_code == 404


# regressions and evals


def test_replay_checks_through_the_api(client, seeded_wrong):
    value_id = seeded_wrong.value("Base", "each_occurrence")["id"]
    actions.decide(value_id, "corrected", "$1,000,000", "p1L7", None)
    results = client.post("/api/regressions/replay", json={"mode": "checks"}).json()
    assert [(r["mode"], r["passed"], r["cost_usd"]) for r in results] == [("checks", True, 0)]
    assert client.get("/api/regressions").json()[0]["last_result"]["passed"] is True


def test_replay_with_a_bad_mode_is_a_400(client):
    assert client.post("/api/regressions/replay", json={"mode": "guess"}).status_code == 400


def test_evals_are_empty_and_unknown_ids_are_404(client):
    assert client.get("/api/evals").json() == []
    assert client.get("/api/evals/1").status_code == 404
