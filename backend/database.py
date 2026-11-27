import json
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator


APP_DATA_DIR = Path(__file__).resolve().parents[1] / "data"
DEFAULT_DATABASE = APP_DATA_DIR / "luqta.sqlite3"
DATABASE_PATH = Path(os.environ.get("LUQTA_DB_PATH", DEFAULT_DATABASE))
SEED_PATH = Path(__file__).with_name("seed.json")


@contextmanager
def connect() -> Iterator[sqlite3.Connection]:
    connection = sqlite3.connect(DATABASE_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def initialize_database() -> None:
    DATABASE_PATH.parent.mkdir(parents=True, exist_ok=True)
    with connect() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                phone TEXT NOT NULL,
                password_hash TEXT NOT NULL
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS listings (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                category TEXT NOT NULL,
                city TEXT NOT NULL,
                price INTEGER NOT NULL CHECK (price > 0),
                condition TEXT NOT NULL,
                posted TEXT NOT NULL,
                featured INTEGER NOT NULL DEFAULT 0,
                image TEXT NOT NULL,
                description TEXT NOT NULL,
                seller TEXT NOT NULL,
                phone TEXT NOT NULL,
                verified INTEGER NOT NULL DEFAULT 0,
                owner_id TEXT REFERENCES users(id)
            )
            """
        )
        listing_columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(listings)").fetchall()
        }
        if "owner_id" not in listing_columns:
            connection.execute(
                "ALTER TABLE listings ADD COLUMN owner_id TEXT REFERENCES users(id)"
            )
        if "images" not in listing_columns:
            connection.execute(
                "ALTER TABLE listings ADD COLUMN images TEXT NOT NULL DEFAULT '[]'"
            )
        count = connection.execute(
            "SELECT COUNT(*) FROM listings"
        ).fetchone()[0]
        if count == 0:
            with SEED_PATH.open(encoding="utf-8") as seed_file:
                seed_listings = json.load(seed_file)
            connection.executemany(
                """
                INSERT INTO listings (
                    id, title, category, city, price, condition, posted,
                    featured, image, description, seller, phone, verified
                ) VALUES (
                    :id, :title, :category, :city, :price, :condition, :posted,
                    :featured, :image, :description, :seller, :phone, :verified
                )
                """,
                seed_listings,
            )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS conversations (
                id TEXT PRIMARY KEY,
                listing_id TEXT NOT NULL REFERENCES listings(id),
                buyer_id TEXT NOT NULL REFERENCES users(id),
                seller_id TEXT NOT NULL REFERENCES users(id),
                created_at TEXT NOT NULL,
                UNIQUE (listing_id, buyer_id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                conversation_id TEXT NOT NULL REFERENCES conversations(id),
                sender_id TEXT NOT NULL REFERENCES users(id),
                recipient_id TEXT NOT NULL REFERENCES users(id),
                body TEXT NOT NULL,
                created_at TEXT NOT NULL,
                read_at TEXT
            )
            """
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS messages_recipient_read "
            "ON messages (recipient_id, read_at)"
        )


def _serialize(row: sqlite3.Row) -> dict[str, Any]:
    listing = dict(row)
    listing["featured"] = bool(listing["featured"])
    listing["verified"] = bool(listing["verified"])
    listing["seller_account_id"] = listing.pop("owner_id", None)
    listing["images"] = json.loads(listing.get("images") or "[]") or [
        listing["image"]
    ]
    return listing


def list_listings() -> list[dict[str, Any]]:
    with connect() as connection:
        rows = connection.execute(
            "SELECT * FROM listings ORDER BY rowid ASC"
        ).fetchall()
    return [_serialize(row) for row in rows]


def create_user(
    name: str,
    email: str,
    phone: str,
    password_hash: str,
) -> dict[str, str]:
    user = {
        "id": f"user-{uuid.uuid4().hex}",
        "name": name,
        "email": email,
        "phone": phone,
        "password_hash": password_hash,
    }
    with connect() as connection:
        connection.execute(
            """
            INSERT INTO users (id, name, email, phone, password_hash)
            VALUES (:id, :name, :email, :phone, :password_hash)
            """,
            user,
        )
    return user


def get_user_by_email(email: str) -> dict[str, str] | None:
    with connect() as connection:
        row = connection.execute(
            "SELECT * FROM users WHERE email = ?", (email,)
        ).fetchone()
    return dict(row) if row else None


def get_user_by_id(user_id: str) -> dict[str, str] | None:
    with connect() as connection:
        row = connection.execute(
            "SELECT * FROM users WHERE id = ?", (user_id,)
        ).fetchone()
    return dict(row) if row else None


def list_user_listings(owner_id: str) -> list[dict[str, Any]]:
    with connect() as connection:
        rows = connection.execute(
            "SELECT * FROM listings WHERE owner_id = ? ORDER BY rowid ASC",
            (owner_id,),
        ).fetchall()
    return [_serialize(row) for row in rows]


def create_listing(values: dict[str, Any], owner_id: str) -> dict[str, Any]:
    images = values.get("images") or [values["image"]]
    listing = {
        **values,
        "image": images[0],
        "images": images,
        "id": f"listing-{uuid.uuid4().hex}",
        "posted": "الآن",
        "featured": False,
        "verified": False,
        "owner_id": owner_id,
        "seller_account_id": owner_id,
    }
    database_values = {
        **listing,
        "images_json": json.dumps(images, ensure_ascii=False),
    }
    with connect() as connection:
        connection.execute(
            """
            INSERT INTO listings (
                id, title, category, city, price, condition, posted,
                featured, image, description, seller, phone, verified, owner_id,
                images
            ) VALUES (
                :id, :title, :category, :city, :price, :condition, :posted,
                :featured, :image, :description, :seller, :phone, :verified,
                :owner_id, :images_json
            )
            """,
            database_values,
        )
    return listing


def set_featured(
    listing_id: str,
    featured: bool,
    owner_id: str,
) -> dict[str, Any] | None:
    with connect() as connection:
        cursor = connection.execute(
            "UPDATE listings SET featured = ? WHERE id = ? AND owner_id = ?",
            (int(featured), listing_id, owner_id),
        )
        if cursor.rowcount == 0:
            return None
        row = connection.execute(
            "SELECT * FROM listings WHERE id = ?", (listing_id,)
        ).fetchone()
    return _serialize(row)


def create_or_get_conversation(
    listing_id: str,
    buyer_id: str,
) -> dict[str, Any] | None:
    with connect() as connection:
        listing = connection.execute(
            "SELECT owner_id FROM listings WHERE id = ?", (listing_id,)
        ).fetchone()
        if listing is None or listing["owner_id"] is None:
            return None
        seller_id = listing["owner_id"]
        if seller_id == buyer_id:
            return None

        connection.execute(
            """
            INSERT OR IGNORE INTO conversations (
                id, listing_id, buyer_id, seller_id, created_at
            ) VALUES (?, ?, ?, ?, ?)
            """,
            (
                f"conversation-{uuid.uuid4().hex}",
                listing_id,
                buyer_id,
                seller_id,
                datetime.now(timezone.utc).isoformat(timespec="seconds"),
            ),
        )
        row = connection.execute(
            """
            SELECT id, listing_id, buyer_id, seller_id, created_at
            FROM conversations
            WHERE listing_id = ? AND buyer_id = ?
            """,
            (listing_id, buyer_id),
        ).fetchone()
    return dict(row)


def list_conversations(user_id: str) -> list[dict[str, Any]]:
    with connect() as connection:
        rows = connection.execute(
            """
            SELECT
                c.id,
                c.listing_id,
                l.title AS listing_title,
                l.image AS listing_image,
                CASE WHEN c.buyer_id = :user_id THEN c.seller_id ELSE c.buyer_id END
                    AS counterpart_id,
                other.name AS counterpart_name,
                COALESCE(latest.body, '') AS latest_message,
                COALESCE(latest.created_at, c.created_at) AS latest_at,
                (
                    SELECT COUNT(*)
                    FROM messages unread
                    WHERE unread.conversation_id = c.id
                      AND unread.recipient_id = :user_id
                      AND unread.read_at IS NULL
                ) AS unread_count
            FROM conversations c
            JOIN listings l ON l.id = c.listing_id
            JOIN users other
              ON other.id = CASE
                    WHEN c.buyer_id = :user_id THEN c.seller_id
                    ELSE c.buyer_id
                 END
            LEFT JOIN messages latest
              ON latest.id = (
                    SELECT MAX(message.id)
                    FROM messages message
                    WHERE message.conversation_id = c.id
                 )
            WHERE c.buyer_id = :user_id OR c.seller_id = :user_id
            ORDER BY latest_at DESC
            """,
            {"user_id": user_id},
        ).fetchall()
    return [dict(row) for row in rows]


def get_conversation_messages(
    conversation_id: str,
    user_id: str,
) -> list[dict[str, Any]] | None:
    with connect() as connection:
        conversation = connection.execute(
            """
            SELECT buyer_id, seller_id FROM conversations WHERE id = ?
            """,
            (conversation_id,),
        ).fetchone()
        if conversation is None or user_id not in (
            conversation["buyer_id"],
            conversation["seller_id"],
        ):
            return None

        connection.execute(
            """
            UPDATE messages
            SET read_at = ?
            WHERE conversation_id = ? AND recipient_id = ? AND read_at IS NULL
            """,
            (
                datetime.now(timezone.utc).isoformat(timespec="seconds"),
                conversation_id,
                user_id,
            ),
        )
        rows = connection.execute(
            """
            SELECT
                m.id,
                m.conversation_id,
                m.sender_id,
                u.name AS sender_name,
                m.body,
                m.created_at
            FROM messages m
            JOIN users u ON u.id = m.sender_id
            WHERE m.conversation_id = ?
            ORDER BY m.id ASC
            """,
            (conversation_id,),
        ).fetchall()
    return [
        {**dict(row), "is_mine": row["sender_id"] == user_id}
        for row in rows
    ]


def create_message(
    conversation_id: str,
    sender_id: str,
    body: str,
) -> dict[str, Any] | None:
    with connect() as connection:
        conversation = connection.execute(
            """
            SELECT buyer_id, seller_id FROM conversations WHERE id = ?
            """,
            (conversation_id,),
        ).fetchone()
        if conversation is None or sender_id not in (
            conversation["buyer_id"],
            conversation["seller_id"],
        ):
            return None
        recipient_id = (
            conversation["seller_id"]
            if sender_id == conversation["buyer_id"]
            else conversation["buyer_id"]
        )
        created_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
        cursor = connection.execute(
            """
            INSERT INTO messages (
                conversation_id, sender_id, recipient_id, body, created_at
            ) VALUES (?, ?, ?, ?, ?)
            """,
            (conversation_id, sender_id, recipient_id, body, created_at),
        )
        row = connection.execute(
            """
            SELECT m.id, m.conversation_id, m.sender_id, u.name AS sender_name,
                   m.body, m.created_at
            FROM messages m
            JOIN users u ON u.id = m.sender_id
            WHERE m.id = ?
            """,
            (cursor.lastrowid,),
        ).fetchone()
    return {**dict(row), "is_mine": True}


def count_unread_messages(user_id: str) -> int:
    with connect() as connection:
        count = connection.execute(
            """
            SELECT COUNT(*) FROM messages
            WHERE recipient_id = ? AND read_at IS NULL
            """,
            (user_id,),
        ).fetchone()[0]
    return int(count)
