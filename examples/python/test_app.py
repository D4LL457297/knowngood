from app import app


def test_app_returns_ok():
    status = []
    body = app({}, lambda s, h: status.append(s))
    assert status == ["200 OK"]
    assert body == [b"ok\n"]
