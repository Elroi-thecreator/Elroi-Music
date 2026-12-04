"""Local SQLite JSON Document Store for persistent songs and saved mixes."""

import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

DB_PATH = Path(__file__).resolve().parent / "elroi_music.db"
_DB_LOCK = threading.Lock()


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with _DB_LOCK:
        conn = _connect()
        try:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS songs (
                    job_id TEXT PRIMARY KEY,
                    filename TEXT NOT NULL,
                    meta_json TEXT NOT NULL DEFAULT '{}',
                    created_at REAL NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS saved_mixes (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    kind TEXT NOT NULL DEFAULT 'karaoke',
                    doc_json TEXT NOT NULL,
                    created_at REAL NOT NULL
                )
                """
            )
            conn.commit()
        finally:
            conn.close()


def upsert_song(
    job_id: str, filename: str, meta: Optional[Dict[str, Any]] = None
) -> None:
    with _DB_LOCK:
        conn = _connect()
        try:
            conn.execute(
                """
                INSERT INTO songs (job_id, filename, meta_json, created_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(job_id) DO UPDATE SET
                    filename = excluded.filename,
                    meta_json = excluded.meta_json
                """,
                (job_id, filename, json.dumps(meta or {}), time.time()),
            )
            conn.commit()
        finally:
            conn.close()


def get_song_filename(job_id: str) -> Optional[str]:
    with _DB_LOCK:
        conn = _connect()
        try:
            row = conn.execute(
                "SELECT filename FROM songs WHERE job_id = ?", (job_id,)
            ).fetchone()
            return str(row["filename"]) if row else None
        finally:
            conn.close()


def list_saved_mixes() -> List[Dict[str, Any]]:
    with _DB_LOCK:
        conn = _connect()
        try:
            rows = conn.execute(
                "SELECT doc_json FROM saved_mixes ORDER BY created_at DESC"
            ).fetchall()
            out: List[Dict[str, Any]] = []
            for r in rows:
                try:
                    out.append(json.loads(r["doc_json"]))
                except Exception:
                    pass
            return out
        finally:
            conn.close()


def insert_saved_mix(mix_doc: Dict[str, Any]) -> Dict[str, Any]:
    mix_id = str(mix_doc["id"])
    name = str(mix_doc.get("name", "Untitled Mix"))
    kind = str(mix_doc.get("kind", "karaoke"))
    with _DB_LOCK:
        conn = _connect()
        try:
            conn.execute(
                """
                INSERT INTO saved_mixes (id, name, kind, doc_json, created_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    doc_json = excluded.doc_json
                """,
                (mix_id, name, kind, json.dumps(mix_doc), time.time()),
            )
            conn.commit()
        finally:
            conn.close()
    return mix_doc


def delete_saved_mix(mix_id: str) -> bool:
    with _DB_LOCK:
        conn = _connect()
        try:
            cur = conn.execute("DELETE FROM saved_mixes WHERE id = ?", (mix_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()
