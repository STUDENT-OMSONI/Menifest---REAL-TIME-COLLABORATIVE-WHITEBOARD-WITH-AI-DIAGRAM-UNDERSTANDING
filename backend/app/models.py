"""SQLAlchemy ORM models for Manifest users, sessions, saved boards, sharing, and OAuth."""
from __future__ import annotations

from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


JSONVariant = JSON().with_variant(JSONB(), "postgresql")


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    email: Mapped[str] = mapped_column(String(255), nullable=False, unique=True)
    color: Mapped[str] = mapped_column(String(16), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    google_sub: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[int] = mapped_column(BigInteger, nullable=False)

    sessions: Mapped[list["UserSession"]] = relationship(
        back_populates="user", cascade="all, delete-orphan", passive_deletes=True
    )
    saved_boards: Mapped[list["SavedBoard"]] = relationship(
        back_populates="user", cascade="all, delete-orphan", passive_deletes=True
    )
    shared_boards: Mapped[list["BoardShare"]] = relationship(
        back_populates="owner", cascade="all, delete-orphan", passive_deletes=True
    )

    __table_args__ = (
        Index("ix_users_google_sub", "google_sub"),
    )


class UserSession(Base):
    __tablename__ = "sessions"

    token: Mapped[str] = mapped_column(String(128), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    expires_at: Mapped[int] = mapped_column(BigInteger, nullable=False)

    user: Mapped[User] = relationship(back_populates="sessions")

    __table_args__ = (
        Index("ix_sessions_user_id", "user_id"),
        Index("ix_sessions_expires_at", "expires_at"),
    )


class SavedBoard(Base):
    __tablename__ = "saved_boards"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    room: Mapped[str] = mapped_column(String(64), nullable=False)
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    shapes_json: Mapped[list[dict[str, Any]]] = mapped_column(JSONVariant, nullable=False)
    last_query: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    last_target: Mapped[str] = mapped_column(String(32), nullable=False, default="", server_default="")
    last_dialect: Mapped[str] = mapped_column(String(32), nullable=False, default="", server_default="")
    updated_at: Mapped[int] = mapped_column(BigInteger, nullable=False)

    user: Mapped[User] = relationship(back_populates="saved_boards")

    __table_args__ = (
        UniqueConstraint("user_id", "room", name="uq_saved_boards_user_room"),
        Index("ix_saved_boards_user_id", "user_id"),
        Index("ix_saved_boards_room", "room"),
        Index("ix_saved_boards_updated_at", "updated_at"),
    )


class BoardShare(Base):
    __tablename__ = "board_shares"

    room: Mapped[str] = mapped_column(String(64), primary_key=True)
    owner_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    access_mode: Mapped[str] = mapped_column(String(24), nullable=False, default="anyone", server_default="anyone")
    link_role: Mapped[str] = mapped_column(String(24), nullable=False, default="edit", server_default="edit")
    updated_at: Mapped[int] = mapped_column(BigInteger, nullable=False)

    owner: Mapped[User] = relationship(back_populates="shared_boards")

    __table_args__ = (
        Index("ix_board_shares_owner_id", "owner_id"),
    )


class OAuthState(Base):
    __tablename__ = "oauth_states"

    state: Mapped[str] = mapped_column(String(128), primary_key=True)
    redirect_uri: Mapped[str] = mapped_column(Text, nullable=False)
    origin: Mapped[str] = mapped_column(Text, nullable=False)
    next_hash: Mapped[str] = mapped_column(String(255), nullable=False, default="", server_default="")
    expires_at: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (
        Index("ix_oauth_states_expires_at", "expires_at"),
    )


class OAuthCode(Base):
    __tablename__ = "oauth_codes"

    code: Mapped[str] = mapped_column(String(128), primary_key=True)
    payload_json: Mapped[dict[str, Any]] = mapped_column(JSONVariant, nullable=False)
    expires_at: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (
        Index("ix_oauth_codes_expires_at", "expires_at"),
    )
