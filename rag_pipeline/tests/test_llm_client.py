import json
import pytest
import llm_client


def test_groq_client_uses_timeout_and_redacts_query_strings(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "test-key")
    monkeypatch.setenv("GROQ_MODEL", "llama-3.3-70b-versatile")
    monkeypatch.setenv("GROQ_TIMEOUT_SECONDS", "5.5")

    captured = {}

    class FakeCompletions:
        def create(self, **kwargs):
            captured["create_kwargs"] = kwargs
            message = type("Msg", (), {
                "content": json.dumps(
                    {
                        "status": "suggested",
                        "summary": "Rename capital_city back to capital.",
                        "mappings": [
                            {
                                "source_path": "$.capital_city",
                                "target_path": "$.capital",
                                "operation": "rename",
                                "evidence_ids": ["fix-1"],
                                "rationale": "Matches fix-1 rename pattern.",
                            }
                        ],
                    }
                )
            })()
            choice = type("Choice", (), {"message": message})()
            return type("Resp", (), {"choices": [choice]})()

    class FakeChat:
        def __init__(self):
            self.completions = FakeCompletions()

    class FakeGroq:
        def __init__(self, **kwargs):
            captured["client_kwargs"] = kwargs
            self.chat = FakeChat()

    monkeypatch.setattr(llm_client, "Groq", FakeGroq)

    proposal = llm_client.generate_fix_proposal(
        change={
            "change_id": "chg-1",
            "provider": "restcountries.com",
            "change_type": "field_renamed",
            "diff_summary": "Drift at https://api.example.com/v1/data?api_key=secret123",
            "expected_schema": {"fields": {"capital": "string"}},
            "observed_schema": {"fields": {"capital_city": "string"}},
        },
        retrieved_fixes=[{"id": "fix-1", "document": "doc", "mapping": []}],
    )

    assert captured["client_kwargs"]["timeout"] == 5.5
    user_payload = captured["create_kwargs"]["messages"][1]["content"]
    assert "secret123" not in user_payload
    assert "https://api.example.com/v1/data?[redacted]" in user_payload
    system_prompt = captured["create_kwargs"]["messages"][0]["content"]
    assert "retrieved_historical_fixes" in system_prompt
    assert '{"fields":' in system_prompt
    assert proposal.status == "suggested"


def test_rejects_hallucinated_evidence_ids(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "test-key")
    monkeypatch.setenv("GROQ_MODEL", "llama-3.3-70b-versatile")

    class FakeCompletions:
        def create(self, **kwargs):
            message = type("Msg", (), {
                "content": json.dumps(
                    {
                        "status": "suggested",
                        "summary": "Rename.",
                        "mappings": [
                            {
                                "source_path": "$.capital_city",
                                "target_path": "$.capital",
                                "operation": "rename",
                                "evidence_ids": ["invented-fix-id"],
                                "rationale": "Invented.",
                            }
                        ],
                    }
                )
            })()
            choice = type("Choice", (), {"message": message})()
            return type("Resp", (), {"choices": [choice]})()

    class FakeChat:
        def __init__(self):
            self.completions = FakeCompletions()

    class FakeGroq:
        def __init__(self, **kwargs):
            self.chat = FakeChat()

    monkeypatch.setattr(llm_client, "Groq", FakeGroq)

    with pytest.raises(ValueError, match="not retrieved"):
        llm_client.generate_fix_proposal(
            change={"change_id": "chg-1"},
            retrieved_fixes=[{"id": "fix-1", "document": "doc", "mapping": []}],
        )
