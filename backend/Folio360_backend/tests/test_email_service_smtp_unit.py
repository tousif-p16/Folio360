"""Focused unit tests for SMTP email service migration (Stage 3A/3B)."""

from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
import smtplib
from types import SimpleNamespace
import uuid

import pytest

from app.core.config import Settings
from app.core.exceptions import AppException
from app.services import account_service
from app.services.email_service import (
    EmailSendResult,
    build_email_change_confirm_url,
    build_password_reset_url,
    build_verification_url,
    send_email,
    send_email_change_verification_email,
    send_password_reset_email,
    send_verification_email,
)


def _smtp_settings(**overrides: object) -> Settings:
    base: dict[str, object] = {
        "_env_file": None,
        "ENVIRONMENT": "testing",
        "FRONTEND_BASE_URL": "http://localhost:5173",
    }
    base.update(overrides)
    return Settings(**base)


def test_smtp_settings_defaults_and_resend_removed() -> None:
    """Verify SMTP defaults target Gmail STARTTLS and RESEND_API_KEY is removed."""
    settings = _smtp_settings()
    assert settings.SMTP_HOST == "smtp.gmail.com"
    assert settings.SMTP_PORT == 587
    assert settings.SMTP_USER is None
    assert settings.SMTP_PASSWORD is None
    assert not hasattr(settings, "RESEND_API_KEY")


def test_send_verification_and_reset_skip_when_smtp_unconfigured(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Unconfigured SMTP_USER/SMTP_PASSWORD returns SmtpNotConfigured cleanly."""
    caplog.set_level("WARNING")
    settings = _smtp_settings()

    verify_res = send_verification_email(
        to_email="user@example.com",
        raw_token="raw-verify-secret-123",
        settings=settings,
    )
    reset_res = send_password_reset_email(
        to_email="user@example.com",
        raw_token="raw-reset-secret-456",
        settings=settings,
    )

    assert verify_res.sent is False
    assert verify_res.error_type == "SmtpNotConfigured"
    assert reset_res.sent is False
    assert reset_res.error_type == "SmtpNotConfigured"

    joined = "\n".join(rec.getMessage() for rec in caplog.records)
    assert "user@example.com" not in joined
    assert "raw-verify-secret-123" not in joined
    assert "raw-reset-secret-456" not in joined


def test_send_email_starttls_flow_and_headers(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Verify STARTTLS handshake, login, Folio360 Admin sender, and zero log leaks."""
    events: list[tuple[str, object]] = []
    sent_messages: list[EmailMessage] = []

    class FakeSMTP:
        def __init__(self, host: str, port: int, timeout: float | None = None) -> None:
            events.append(("init", (host, port, timeout)))

        def __enter__(self) -> "FakeSMTP":
            return self

        def __exit__(self, *_args: object) -> bool:
            events.append(("quit", None))
            return False

        def ehlo(self) -> tuple[int, bytes]:
            events.append(("ehlo", None))
            return (250, b"ok")

        def starttls(self, context: object = None) -> tuple[int, bytes]:
            events.append(("starttls", context is not None))
            return (220, b"ready")

        def login(self, user: str, password: str) -> tuple[int, bytes]:
            events.append(("login", (user, password)))
            return (235, b"auth ok")

        def send_message(self, msg: EmailMessage) -> dict[str, object]:
            sent_messages.append(msg)
            return {}

    monkeypatch.setattr(smtplib, "SMTP", FakeSMTP)
    caplog.set_level("INFO")

    secret_app_pw = "abcd efgh ijkl mnop"
    settings = _smtp_settings(
        SMTP_HOST="smtp.gmail.com",
        SMTP_PORT=587,
        SMTP_USER="folio360.mailer@gmail.com",
        SMTP_PASSWORD=secret_app_pw,
        EMAIL_FROM_ADDRESS="no-reply@folio360.local",
        EMAIL_SEND_TIMEOUT_SECONDS=7.0,
    )

    verify_res = send_verification_email(
        to_email="recipient@example.com",
        raw_token="verify-tok-xyz",
        settings=settings,
    )
    reset_res = send_password_reset_email(
        to_email="recipient@example.com",
        raw_token="reset-tok-uvw",
        settings=settings,
    )
    direct_res = send_email(
        to_email="recipient@example.com",
        subject="Custom Subject",
        html_content="<p>Hello</p>",
        settings=settings,
    )

    assert verify_res.sent is True and verify_res.provider_message_id
    assert reset_res.sent is True and reset_res.provider_message_id
    assert direct_res.sent is True and direct_res.provider_message_id
    assert len(sent_messages) == 3

    assert ("init", ("smtp.gmail.com", 587, 7.0)) in events
    assert ("starttls", True) in events
    assert ("login", ("folio360.mailer@gmail.com", secret_app_pw)) in events

    verify_msg, reset_msg, direct_msg = sent_messages
    assert "Folio360 Admin" in str(verify_msg["From"])
    assert "folio360.mailer@gmail.com" in str(verify_msg["From"])
    assert verify_msg["To"] == "recipient@example.com"
    assert verify_msg["Subject"] == "Verify your Folio360 email address"

    verify_plain = verify_msg.get_body(preferencelist=("plain",)).get_content()
    verify_html = verify_msg.get_body(preferencelist=("html",)).get_content()
    expected_verify_url = build_verification_url("http://localhost:5173", "verify-tok-xyz")
    assert expected_verify_url in verify_plain
    assert expected_verify_url in verify_html

    reset_plain = reset_msg.get_body(preferencelist=("plain",)).get_content()
    reset_html = reset_msg.get_body(preferencelist=("html",)).get_content()
    expected_reset_url = build_password_reset_url("http://localhost:5173", "reset-tok-uvw")
    assert expected_reset_url in reset_plain
    assert expected_reset_url in reset_html
    assert direct_msg["Subject"] == "Custom Subject"

    joined = "\n".join(rec.getMessage() for rec in caplog.records)
    assert secret_app_pw not in joined
    assert "verify-tok-xyz" not in joined
    assert "reset-tok-uvw" not in joined
    assert "recipient@example.com" not in joined


def test_send_email_handles_smtp_exception_without_leaking(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Verify SMTP failures return sanitized EmailSendResult without raising."""

    class FailingSMTP:
        def __init__(self, *_args: object, **_kwargs: object) -> None:
            raise smtplib.SMTPAuthenticationError(535, b"5.7.8 Bad credentials")

    monkeypatch.setattr(smtplib, "SMTP", FailingSMTP)
    caplog.set_level("WARNING")

    settings = _smtp_settings(
        SMTP_USER="folio360.mailer@gmail.com",
        SMTP_PASSWORD="super-secret-app-password",
    )
    res = send_verification_email(
        to_email="user@example.com",
        raw_token="secret-verify-token",
        settings=settings,
    )

    assert res.sent is False
    assert res.error_type == "SMTPAuthenticationError"

    joined = "\n".join(rec.getMessage() for rec in caplog.records)
    assert "super-secret-app-password" not in joined
    assert "secret-verify-token" not in joined
    assert "user@example.com" not in joined


def test_send_email_marks_refused_recipients_as_failed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Non-empty refused dict returned by smtplib.send_message must report sent=False."""

    class RefusingSMTP:
        def __init__(self, *_args: object, **_kwargs: object) -> None:
            pass

        def __enter__(self) -> "RefusingSMTP":
            return self

        def __exit__(self, *_args: object) -> bool:
            return False

        def ehlo(self) -> tuple[int, bytes]:
            return (250, b"ok")

        def starttls(self, context: object = None) -> tuple[int, bytes]:
            return (220, b"ready")

        def login(self, _user: str, _password: str) -> tuple[int, bytes]:
            return (235, b"ok")

        def send_message(self, _msg: EmailMessage) -> dict[str, tuple[int, bytes]]:
            return {"bad@example.com": (550, b"5.1.1 User unknown")}

    monkeypatch.setattr(smtplib, "SMTP", RefusingSMTP)
    settings = _smtp_settings(
        SMTP_USER="folio360.mailer@gmail.com",
        SMTP_PASSWORD="app-password",
    )

    res = send_email_change_verification_email(
        to_email="bad@example.com",
        raw_token="raw-change-token",
        settings=settings,
    )
    assert res.sent is False
    assert res.error_type == "SMTPRecipientsRefused"


def test_request_email_change_fails_and_revokes_token_when_smtp_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """request_email_change must not report success when SMTP submission fails."""
    user = SimpleNamespace(
        id=uuid.uuid4(),
        email="old@example.com",
        is_active=True,
        auth_version=1,
        password_hash=None,
    )
    now_ts = int(datetime.now(timezone.utc).timestamp())

    class _FakeDb:
        def __init__(self) -> None:
            self.added: list[object] = []
            self.executed: list[object] = []
            self.commits = 0

        def execute(self, stmt: object) -> object:
            self.executed.append(stmt)
            if len(self.executed) == 1:
                return SimpleNamespace(scalar_one_or_none=lambda: user)
            return SimpleNamespace(
                scalar_one_or_none=lambda: None,
                scalars=lambda: SimpleNamespace(all=lambda: []),
            )

        def add(self, obj: object) -> None:
            self.added.append(obj)

        def commit(self) -> None:
            self.commits += 1

        def rollback(self) -> None:
            pass

    monkeypatch.setattr(
        account_service,
        "send_email_change_verification_email",
        lambda **_kwargs: EmailSendResult(sent=False, error_type="SMTPAuthenticationError"),
    )

    db = _FakeDb()
    with pytest.raises(AppException) as exc_info:
        account_service.request_email_change(
            db,  # type: ignore[arg-type]
            user_id=user.id,
            expected_auth_version=1,
            token_iat=now_ts,
            new_email="new@example.com",
            current_password=None,
            ip_address="127.0.0.1",
            user_agent="pytest",
            settings=_smtp_settings(),
        )

    assert exc_info.value.status_code == 503
    assert exc_info.value.error_code == "EMAIL_DELIVERY_FAILED"
    # Old login email remains unchanged and a second commit revoked the failed token
    assert user.email == "old@example.com"
    assert db.commits == 2


def test_request_email_change_succeeds_when_smtp_accepts_and_confirm_enforces_expiry_and_single_use(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Successful SMTP acceptance keeps old email until confirmation; expired/consumed tokens fail."""
    user = SimpleNamespace(
        id=uuid.uuid4(),
        email="old@example.com",
        is_active=True,
        auth_version=1,
        password_hash=None,
    )
    now = datetime.now(timezone.utc)
    captured: list[tuple[str, str]] = []

    class _FakeDb:
        def __init__(self) -> None:
            self.executed: list[object] = []

        def execute(self, stmt: object) -> object:
            self.executed.append(stmt)
            if len(self.executed) == 1:
                return SimpleNamespace(scalar_one_or_none=lambda: user)
            return SimpleNamespace(
                scalar_one_or_none=lambda: None,
                scalars=lambda: SimpleNamespace(all=lambda: []),
            )

        def add(self, _obj: object) -> None:
            pass

        def commit(self) -> None:
            pass

        def rollback(self) -> None:
            pass

    def _fake_send(*, to_email: str, raw_token: str, settings: Settings) -> EmailSendResult:
        url = build_email_change_confirm_url(settings.FRONTEND_BASE_URL, raw_token)
        captured.append((to_email, url))
        return EmailSendResult(sent=True, provider_message_id="<accepted@gmail.com>")

    monkeypatch.setattr(account_service, "send_email_change_verification_email", _fake_send)

    msg, pending = account_service.request_email_change(
        _FakeDb(),  # type: ignore[arg-type]
        user_id=user.id,
        expected_auth_version=1,
        token_iat=int(now.timestamp()),
        new_email="new@example.com",
        current_password=None,
        ip_address="127.0.0.1",
        user_agent="pytest",
        settings=_smtp_settings(),
    )
    assert pending == "new@example.com"
    assert "Confirmation email sent" in msg
    assert user.email == "old@example.com"
    assert len(captured) == 1
    assert captured[0][0] == "new@example.com"
    assert captured[0][1].startswith("http://localhost:5173/workspace/settings?email_change_token=")

    # Expired and already-consumed tokens are rejected by confirm_email_change
    for bad_token in (
        SimpleNamespace(
            id=uuid.uuid4(),
            user_id=user.id,
            new_email="new@example.com",
            consumed_at=None,
            revoked_at=None,
            expires_at=now - timedelta(minutes=1),
        ),
        SimpleNamespace(
            id=uuid.uuid4(),
            user_id=user.id,
            new_email="new@example.com",
            consumed_at=now - timedelta(minutes=1),
            revoked_at=None,
            expires_at=now + timedelta(hours=23),
        ),
    ):
        class _ConfirmDb:
            def __init__(self, tok: SimpleNamespace) -> None:
                self.tok = tok
                self.step = 0

            def execute(self, _stmt: object) -> object:
                self.step += 1
                if self.step == 1:
                    return SimpleNamespace(scalar_one_or_none=lambda: self.tok)
                if self.step == 2:
                    return SimpleNamespace(scalar_one_or_none=lambda: user)
                return SimpleNamespace(scalar_one_or_none=lambda: self.tok)

            def rollback(self) -> None:
                pass

        with pytest.raises(AppException) as err:
            account_service.confirm_email_change(
                _ConfirmDb(bad_token),  # type: ignore[arg-type]
                raw_token="some-token",
                ip_address="127.0.0.1",
                user_agent="pytest",
            )
        assert err.value.status_code == 400
        assert user.email == "old@example.com"
