"""Durable SQLite persistence and worker lifecycle manager for Batch Studio."""

from __future__ import annotations

import json
import os
import signal
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any

from batch_models import (
    BatchItemTemplate,
    BatchPlan,
    BatchPlanCreate,
    BatchPlanUpdate,
    PublishPolicy,
    RuntimePolicy,
    builtin_plan_templates,
    plan_steps_for_item,
    resolve_day_string,
    shanghai_now_iso,
)
from pipeline_tasks import sanitize_text

TERMINAL_RUN_STATES = frozenset({"done", "partial_failed", "failed", "cancelled"})
LIVE_RUN_STATES = frozenset({"queued", "running", "paused"})
TERMINAL_ITEM_STATES = frozenset({"done", "failed", "skipped", "cancelled"})


def _summarize_items(items: list[dict[str, Any]]) -> dict[str, Any]:
    counts = {
        "total": len(items),
        "done": 0,
        "failed": 0,
        "running": 0,
        "queued": 0,
        "paused": 0,
        "skipped": 0,
        "cancelled": 0,
    }
    total_steps = 0
    done_steps = 0
    published_bilibili = 0
    published_youtube = 0
    for it in items:
        st = str(it.get("state") or "pending")
        if st in counts:
            counts[st] += 1
        elif st == "pending":
            counts["queued"] += 1
        steps = it.get("steps") or []
        if st == "skipped":
            continue
        if steps:
            total_steps += len(steps)
            done_steps += sum(1 for s in steps if s.get("state") == "done")
        else:
            total_steps += 1
            if st == "done":
                done_steps += 1
        pub = (it.get("outputs") or {}).get("published") or {}
        if isinstance(pub, dict):
            if pub.get("bilibili"):
                published_bilibili += 1
            if pub.get("youtube"):
                published_youtube += 1

    pct = int(round(100 * done_steps / total_steps)) if total_steps > 0 else 100
    counts["percent"] = max(0, min(100, pct))
    counts["done_steps"] = done_steps
    counts["total_steps"] = total_steps
    counts["published_bilibili"] = published_bilibili
    counts["published_youtube"] = published_youtube
    return counts


class BatchStore:
    """SQLite-backed store for batch plans, runs, items, and serial worker process."""

    def __init__(
        self,
        batch_dir: Path | str,
        *,
        runtime_context: dict[str, Any] | None = None,
        seed_defaults: bool = True,
        auto_spawn_worker: bool = True,
    ) -> None:
        self.directory = Path(batch_dir).resolve()
        self.directory.mkdir(parents=True, exist_ok=True)
        self.logs_dir = self.directory / "runs"
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        self.db = self.directory / "batch.sqlite3"
        self.pid_file = self.directory / "worker.pid"
        self.context_file = self.directory / "runtime_context.json"
        self._dispatch = threading.Lock()
        self._process: subprocess.Popen[Any] | None = None
        self._crash_streak = 0
        self._max_crashes = 3
        self._auto_spawn_worker = auto_spawn_worker

        if runtime_context is not None:
            self.write_runtime_context(runtime_context)

        with self.connection() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("PRAGMA synchronous=NORMAL")
            db.execute(
                "CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
            )
            db.execute(
                """
                CREATE TABLE IF NOT EXISTS batch_plans (
                    id TEXT PRIMARY KEY,
                    pinned INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    document TEXT NOT NULL
                )
                """
            )
            db.execute(
                """
                CREATE TABLE IF NOT EXISTS batch_runs (
                    id TEXT PRIMARY KEY,
                    plan_id TEXT,
                    state TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    document TEXT NOT NULL
                )
                """
            )
            db.execute(
                """
                CREATE TABLE IF NOT EXISTS batch_items (
                    id TEXT PRIMARY KEY,
                    run_id TEXT NOT NULL,
                    seq INTEGER NOT NULL,
                    state TEXT NOT NULL,
                    document TEXT NOT NULL
                )
                """
            )
            db.execute(
                "CREATE INDEX IF NOT EXISTS idx_batch_items_run_seq ON batch_items(run_id, seq)"
            )
            db.execute(
                "CREATE INDEX IF NOT EXISTS idx_batch_items_state ON batch_items(state)"
            )
            db.execute(
                "CREATE INDEX IF NOT EXISTS idx_batch_runs_state ON batch_runs(state)"
            )
            db.execute(
                "CREATE INDEX IF NOT EXISTS idx_batch_runs_plan_created ON batch_runs(plan_id, created_at DESC)"
            )

        if seed_defaults:
            self._seed_builtin_plans_if_needed()

    def write_runtime_context(self, ctx: dict[str, Any]) -> None:
        self.context_file.write_text(
            json.dumps(ctx, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )

    def read_runtime_context(self) -> dict[str, Any]:
        if not self.context_file.is_file():
            return {}
        try:
            raw = json.loads(self.context_file.read_text(encoding="utf-8"))
            return raw if isinstance(raw, dict) else {}
        except (OSError, ValueError):
            return {}

    @contextmanager
    def connection(self, *, write: bool = False):
        with closing(sqlite3.connect(self.db, timeout=15)) as db, db:
            db.execute("PRAGMA busy_timeout=15000")
            if write:
                db.execute("BEGIN IMMEDIATE")
            yield db

    def _seed_builtin_plans_if_needed(self) -> None:
        with self.connection(write=True) as db:
            seeded = db.execute(
                "SELECT value FROM kv WHERE key='seeded_builtin_v1'"
            ).fetchone()
            if seeded is not None:
                return
            existing_count = db.execute("SELECT COUNT(*) FROM batch_plans").fetchone()[0]
            now = shanghai_now_iso()
            if existing_count == 0:
                for tpl in builtin_plan_templates():
                    plan_id = f"plan_{uuid.uuid4().hex[:10]}"
                    doc = BatchPlan(
                        id=plan_id,
                        name=tpl["name"],
                        description=tpl.get("description", ""),
                        pinned=bool(tpl.get("pinned", False)),
                        builtin_template_id=tpl["id"],
                        items=[BatchItemTemplate.model_validate(i) for i in tpl["items"]],
                        publish_policy=PublishPolicy.model_validate(
                            tpl.get("publish_policy") or {}
                        ),
                        runtime_policy=RuntimePolicy.model_validate(
                            tpl.get("runtime_policy") or {}
                        ),
                        created_at=now,
                        updated_at=now,
                    ).model_dump()
                    db.execute(
                        "INSERT INTO batch_plans (id, pinned, created_at, updated_at, document) VALUES (?,?,?,?,?)",
                        (
                            plan_id,
                            1 if doc["pinned"] else 0,
                            now,
                            now,
                            json.dumps(doc, ensure_ascii=False),
                        ),
                    )
            db.execute(
                "INSERT OR REPLACE INTO kv (key, value) VALUES ('seeded_builtin_v1', '1')"
            )

    # ── Plans CRUD ──────────────────────────────────────────────────────────

    def list_plans(self) -> list[dict[str, Any]]:
        with self.connection() as db:
            rows = db.execute(
                "SELECT document FROM batch_plans ORDER BY pinned DESC, updated_at DESC, rowid DESC"
            ).fetchall()
        return [json.loads(r[0]) for r in rows]

    def get_plan(self, plan_id: str) -> dict[str, Any]:
        with self.connection() as db:
            row = db.execute(
                "SELECT document FROM batch_plans WHERE id=?", (plan_id,)
            ).fetchone()
        if not row:
            raise KeyError(plan_id)
        return json.loads(row[0])

    def create_plan(
        self,
        body: BatchPlanCreate,
        *,
        builtin_template_id: str | None = None,
    ) -> dict[str, Any]:
        now = shanghai_now_iso()
        plan_id = f"plan_{uuid.uuid4().hex[:10]}"
        doc = BatchPlan(
            id=plan_id,
            name=body.name,
            description=body.description,
            pinned=body.pinned,
            builtin_template_id=builtin_template_id,
            items=body.items,
            publish_policy=body.publish_policy,
            runtime_policy=body.runtime_policy,
            created_at=now,
            updated_at=now,
        ).model_dump()
        with self.connection(write=True) as db:
            db.execute(
                "INSERT INTO batch_plans (id, pinned, created_at, updated_at, document) VALUES (?,?,?,?,?)",
                (
                    plan_id,
                    1 if doc["pinned"] else 0,
                    now,
                    now,
                    json.dumps(doc, ensure_ascii=False),
                ),
            )
        return doc

    def update_plan(self, plan_id: str, body: BatchPlanUpdate) -> dict[str, Any]:
        now = shanghai_now_iso()
        with self.connection(write=True) as db:
            row = db.execute(
                "SELECT document FROM batch_plans WHERE id=?", (plan_id,)
            ).fetchone()
            if not row:
                raise KeyError(plan_id)
            doc = json.loads(row[0])
            patch = body.model_dump(exclude_none=True)
            for k, v in patch.items():
                doc[k] = v
            doc["updated_at"] = now
            validated = BatchPlan.model_validate(doc).model_dump()
            db.execute(
                "UPDATE batch_plans SET pinned=?, updated_at=?, document=? WHERE id=?",
                (
                    1 if validated["pinned"] else 0,
                    now,
                    json.dumps(validated, ensure_ascii=False),
                    plan_id,
                ),
            )
            return validated

    def duplicate_plan(self, plan_id: str) -> dict[str, Any]:
        orig = self.get_plan(plan_id)
        cloned_items: list[BatchItemTemplate] = []
        for raw in orig.get("items") or []:
            item_copy = dict(raw)
            item_copy["id"] = f"it_{uuid.uuid4().hex[:8]}"
            cloned_items.append(BatchItemTemplate.model_validate(item_copy))
        base_name = str(orig.get("name") or "批量方案").strip()
        new_name = (base_name + "（副本）")[:80]
        return self.create_plan(
            BatchPlanCreate(
                name=new_name,
                description=orig.get("description", ""),
                pinned=False,
                items=cloned_items,
                publish_policy=PublishPolicy.model_validate(
                    orig.get("publish_policy") or {}
                ),
                runtime_policy=RuntimePolicy.model_validate(
                    orig.get("runtime_policy") or {}
                ),
            )
        )

    def delete_plan(self, plan_id: str) -> None:
        with self.connection(write=True) as db:
            cur = db.execute("DELETE FROM batch_plans WHERE id=?", (plan_id,))
            if cur.rowcount == 0:
                raise KeyError(plan_id)

    def _record_plan_last_run(
        self, db: sqlite3.Connection, plan_id: str | None, run_id: str, state: str, ts: str
    ) -> None:
        if not plan_id:
            return
        row = db.execute(
            "SELECT document FROM batch_plans WHERE id=?", (plan_id,)
        ).fetchone()
        if not row:
            return
        doc = json.loads(row[0])
        doc["last_run_id"] = run_id
        doc["last_run_state"] = state
        doc["last_run_at"] = ts
        db.execute(
            "UPDATE batch_plans SET document=? WHERE id=?",
            (json.dumps(doc, ensure_ascii=False), plan_id),
        )

    def _refresh_plan_last_run(self, db: sqlite3.Connection, plan_id: str | None) -> None:
        if not plan_id:
            return
        prow = db.execute(
            "SELECT document FROM batch_plans WHERE id=?", (plan_id,)
        ).fetchone()
        if not prow:
            return
        doc = json.loads(prow[0])
        latest = db.execute(
            "SELECT id, state, updated_at, created_at FROM batch_runs "
            "WHERE plan_id=? ORDER BY created_at DESC LIMIT 1",
            (plan_id,),
        ).fetchone()
        if latest:
            doc["last_run_id"] = latest[0]
            doc["last_run_state"] = latest[1]
            doc["last_run_at"] = latest[2] or latest[3]
        else:
            doc["last_run_id"] = None
            doc["last_run_state"] = None
            doc["last_run_at"] = None
        db.execute(
            "UPDATE batch_plans SET document=? WHERE id=?",
            (json.dumps(doc, ensure_ascii=False), plan_id),
        )

    # ── Runs & Items ────────────────────────────────────────────────────────

    def create_run(
        self,
        *,
        name: str,
        items: list[BatchItemTemplate],
        publish_policy: PublishPolicy,
        runtime_policy: RuntimePolicy,
        plan_id: str | None = None,
        preflight_report: dict[str, Any] | None = None,
        day_override: str | None = None,
        channel_labels: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        now = shanghai_now_iso()
        run_id = f"run_{uuid.uuid4().hex[:10]}"
        instantiated_items: list[dict[str, Any]] = []
        enabled_count = 0

        for seq, tpl in enumerate(items, start=1):
            resolved_day = (
                resolve_day_string("fixed", day_override)
                if day_override
                else resolve_day_string(tpl.day_mode, tpl.fixed_day)
            )
            steps = plan_steps_for_item(tpl, publish_policy)
            item_state = "queued" if tpl.enabled else "skipped"
            if tpl.enabled:
                enabled_count += 1
            else:
                for st in steps:
                    st["state"] = "skipped"
            item_doc: dict[str, Any] = {
                "id": f"bi_{uuid.uuid4().hex[:10]}",
                "run_id": run_id,
                "seq": seq,
                "template_id": tpl.id,
                "task_type": tpl.task_type,
                "label": tpl.display_title(channel_labels),
                "state": item_state,
                "resolved_day": resolved_day,
                "config": tpl.model_dump(),
                "steps": steps,
                "outputs": {},
                "error": "",
                "error_detail": "",
                "started_at": None,
                "finished_at": now if not tpl.enabled else None,
                "updated_at": now,
            }
            instantiated_items.append(item_doc)

        if enabled_count == 0:
            raise ValueError("批量方案中至少需要启用 1 条子任务")

        summary = _summarize_items(instantiated_items)
        run_doc: dict[str, Any] = {
            "id": run_id,
            "plan_id": plan_id,
            "name": name.strip() or "临时批量任务",
            "state": "queued",
            "pause_requested": False,
            "active_item_id": None,
            "active_step_id": None,
            "status_note": "已加入串行队列，等待执行",
            "publish_policy": publish_policy.model_dump(),
            "runtime_policy": runtime_policy.model_dump(),
            "preflight_report": preflight_report,
            "summary": summary,
            "error": "",
            "created_at": now,
            "started_at": None,
            "finished_at": None,
            "updated_at": now,
        }

        with self.connection(write=True) as db:
            db.execute(
                "INSERT INTO batch_runs (id, plan_id, state, created_at, updated_at, document) VALUES (?,?,?,?,?,?)",
                (
                    run_id,
                    plan_id,
                    run_doc["state"],
                    now,
                    now,
                    json.dumps(run_doc, ensure_ascii=False),
                ),
            )
            for it in instantiated_items:
                db.execute(
                    "INSERT INTO batch_items (id, run_id, seq, state, document) VALUES (?,?,?,?,?)",
                    (
                        it["id"],
                        run_id,
                        it["seq"],
                        it["state"],
                        json.dumps(it, ensure_ascii=False),
                    ),
                )
            self._record_plan_last_run(db, plan_id, run_id, run_doc["state"], now)

        return {**run_doc, "items": instantiated_items}

    def _load_items(self, db: sqlite3.Connection, run_id: str) -> list[dict[str, Any]]:
        rows = db.execute(
            "SELECT document FROM batch_items WHERE run_id=? ORDER BY seq ASC",
            (run_id,),
        ).fetchall()
        return [json.loads(r[0]) for r in rows]

    def list_runs(self, *, limit: int = 40) -> list[dict[str, Any]]:
        with self.connection() as db:
            rows = db.execute(
                "SELECT document FROM batch_runs ORDER BY rowid DESC LIMIT ?",
                (max(1, min(limit, 200)),),
            ).fetchall()
            runs: list[dict[str, Any]] = []
            for row in rows:
                doc = json.loads(row[0])
                items = self._load_items(db, doc["id"])
                doc["summary"] = _summarize_items(items)
                doc["items"] = items
                runs.append(doc)
            return runs

    def get_run(self, run_id: str) -> dict[str, Any]:
        with self.connection() as db:
            row = db.execute(
                "SELECT document FROM batch_runs WHERE id=?", (run_id,)
            ).fetchone()
            if not row:
                raise KeyError(run_id)
            doc = json.loads(row[0])
            items = self._load_items(db, run_id)
            doc["summary"] = _summarize_items(items)
            doc["items"] = items
            return doc

    def active_counts(self) -> dict[str, int]:
        with self.connection() as db:
            rows = db.execute(
                "SELECT state, COUNT(*) FROM batch_runs WHERE state IN ('queued','running','paused') GROUP BY state"
            ).fetchall()
        counts = {"queued": 0, "running": 0, "paused": 0, "total": 0}
        for state, cnt in rows:
            if state in counts:
                counts[state] = int(cnt)
                counts["total"] += int(cnt)
        return counts

    def claim_next_run(self) -> dict[str, Any] | None:
        now = shanghai_now_iso()
        with self.connection(write=True) as db:
            row = db.execute(
                "SELECT id, document FROM batch_runs WHERE state IN ('running','queued') ORDER BY CASE WHEN state='running' THEN 0 ELSE 1 END, rowid ASC LIMIT 1"
            ).fetchone()
            if not row:
                return None
            run_id, raw = row
            doc = json.loads(raw)
            if doc.get("pause_requested") or doc.get("state") == "paused":
                return None
            if doc["state"] == "queued":
                doc["state"] = "running"
                doc["started_at"] = doc.get("started_at") or now
                doc["status_note"] = "正在按顺序执行批量任务"
                doc["updated_at"] = now
                db.execute(
                    "UPDATE batch_runs SET state=?, updated_at=?, document=? WHERE id=?",
                    ("running", now, json.dumps(doc, ensure_ascii=False), run_id),
                )
                self._record_plan_last_run(db, doc.get("plan_id"), run_id, "running", now)
            doc["items"] = self._load_items(db, run_id)
            return doc

    def claim_next_item(self, run_id: str) -> dict[str, Any] | None:
        now = shanghai_now_iso()
        with self.connection(write=True) as db:
            run_row = db.execute(
                "SELECT document FROM batch_runs WHERE id=?", (run_id,)
            ).fetchone()
            if not run_row:
                return None
            run_doc = json.loads(run_row[0])
            if run_doc["state"] in ("paused", "cancelled") or run_doc.get("pause_requested"):
                return None
            item_row = db.execute(
                "SELECT id, document FROM batch_items WHERE run_id=? AND state IN ('queued','pending') ORDER BY seq ASC LIMIT 1",
                (run_id,),
            ).fetchone()
            if not item_row:
                return None
            item_id, raw_item = item_row
            item_doc = json.loads(raw_item)
            item_doc["state"] = "running"
            item_doc["started_at"] = item_doc.get("started_at") or now
            item_doc["updated_at"] = now
            db.execute(
                "UPDATE batch_items SET state=?, document=? WHERE id=?",
                ("running", json.dumps(item_doc, ensure_ascii=False), item_id),
            )
            items = self._load_items(db, run_id)
            run_doc["state"] = "running"
            run_doc["active_item_id"] = item_id
            run_doc["summary"] = _summarize_items(items)
            run_doc["status_note"] = f"正在执行：{item_doc['label']}"
            run_doc["updated_at"] = now
            db.execute(
                "UPDATE batch_runs SET state=?, updated_at=?, document=? WHERE id=?",
                ("running", now, json.dumps(run_doc, ensure_ascii=False), run_id),
            )
            return item_doc

    def get_run_control(self, run_id: str) -> tuple[str, bool]:
        with self.connection() as db:
            row = db.execute(
                "SELECT document FROM batch_runs WHERE id=?", (run_id,)
            ).fetchone()
            if not row:
                return ("cancelled", False)
            doc = json.loads(row[0])
            return (str(doc.get("state") or "cancelled"), bool(doc.get("pause_requested")))

    def update_step(
        self,
        run_id: str,
        item_id: str,
        step_id: str,
        state: str,
        *,
        detail: str | None = None,
        error: str | None = None,
        outputs_patch: dict[str, Any] | None = None,
        status_note: str | None = None,
    ) -> dict[str, Any]:
        now = shanghai_now_iso()
        with self.connection(write=True) as db:
            irow = db.execute(
                "SELECT document FROM batch_items WHERE id=? AND run_id=?",
                (item_id, run_id),
            ).fetchone()
            rrow = db.execute(
                "SELECT document FROM batch_runs WHERE id=?", (run_id,)
            ).fetchone()
            if not irow or not rrow:
                raise KeyError(item_id)
            item_doc = json.loads(irow[0])
            run_doc = json.loads(rrow[0])
            if item_doc["state"] == "cancelled" or run_doc["state"] == "cancelled":
                return item_doc

            for st in item_doc.get("steps") or []:
                if st["id"] == step_id:
                    if st.get("started_at") is None and state in ("running", "done", "failed"):
                        st["started_at"] = now
                    if state in ("done", "failed", "skipped", "cancelled"):
                        st["finished_at"] = now
                    st["state"] = state
                    if detail is not None:
                        st["detail"] = sanitize_text(detail, max_len=300)
                    if error is not None:
                        st["error"] = sanitize_text(error, max_len=400)
                    break

            if outputs_patch:
                outputs = dict(item_doc.get("outputs") or {})
                for k, v in outputs_patch.items():
                    if k in ("published", "deliveries") and isinstance(v, dict) and isinstance(outputs.get(k), dict):
                        merged = dict(outputs[k])
                        merged.update(v)
                        outputs[k] = merged
                    else:
                        outputs[k] = v
                item_doc["outputs"] = outputs

            item_doc["updated_at"] = now
            db.execute(
                "UPDATE batch_items SET document=? WHERE id=?",
                (json.dumps(item_doc, ensure_ascii=False), item_id),
            )
            items = self._load_items(db, run_id)
            run_doc["summary"] = _summarize_items(items)
            if state == "running":
                run_doc["active_item_id"] = item_id
                run_doc["active_step_id"] = step_id
            if status_note:
                run_doc["status_note"] = status_note
            run_doc["updated_at"] = now
            db.execute(
                "UPDATE batch_runs SET updated_at=?, document=? WHERE id=?",
                (now, json.dumps(run_doc, ensure_ascii=False), run_id),
            )
            return item_doc

    def set_run_status_note(self, run_id: str, note: str) -> None:
        now = shanghai_now_iso()
        with self.connection(write=True) as db:
            row = db.execute(
                "SELECT document FROM batch_runs WHERE id=?", (run_id,)
            ).fetchone()
            if not row:
                return
            doc = json.loads(row[0])
            if doc["state"] == "cancelled":
                return
            doc["status_note"] = note
            doc["updated_at"] = now
            db.execute(
                "UPDATE batch_runs SET updated_at=?, document=? WHERE id=?",
                (now, json.dumps(doc, ensure_ascii=False), run_id),
            )

    def mark_item_paused(self, run_id: str, item_id: str) -> dict[str, Any]:
        now = shanghai_now_iso()
        with self.connection(write=True) as db:
            irow = db.execute(
                "SELECT document FROM batch_items WHERE id=? AND run_id=?",
                (item_id, run_id),
            ).fetchone()
            rrow = db.execute(
                "SELECT document FROM batch_runs WHERE id=?", (run_id,)
            ).fetchone()
            if not irow or not rrow:
                raise KeyError(item_id)
            item_doc = json.loads(irow[0])
            run_doc = json.loads(rrow[0])
            if item_doc["state"] == "cancelled":
                return item_doc
            item_doc["state"] = "paused"
            item_doc["updated_at"] = now
            db.execute(
                "UPDATE batch_items SET state=?, document=? WHERE id=?",
                ("paused", json.dumps(item_doc, ensure_ascii=False), item_id),
            )
            items = self._load_items(db, run_id)
            run_doc["state"] = "paused"
            run_doc["pause_requested"] = True
            run_doc["active_item_id"] = None
            run_doc["active_step_id"] = None
            run_doc["status_note"] = f"已暂停（保留 {item_doc['label']} 已完成步骤，可随时继续）"
            run_doc["summary"] = _summarize_items(items)
            run_doc["updated_at"] = now
            db.execute(
                "UPDATE batch_runs SET state=?, updated_at=?, document=? WHERE id=?",
                ("paused", now, json.dumps(run_doc, ensure_ascii=False), run_id),
            )
            self._record_plan_last_run(db, run_doc.get("plan_id"), run_id, "paused", now)
            return item_doc

    def finish_item(
        self,
        run_id: str,
        item_id: str,
        *,
        error: str | None = None,
        error_detail: str | None = None,
    ) -> dict[str, Any]:
        now = shanghai_now_iso()
        with self.connection(write=True) as db:
            irow = db.execute(
                "SELECT document FROM batch_items WHERE id=? AND run_id=?",
                (item_id, run_id),
            ).fetchone()
            rrow = db.execute(
                "SELECT document FROM batch_runs WHERE id=?", (run_id,)
            ).fetchone()
            if not irow or not rrow:
                raise KeyError(item_id)
            item_doc = json.loads(irow[0])
            run_doc = json.loads(rrow[0])
            if item_doc["state"] == "cancelled" or run_doc["state"] == "cancelled":
                return item_doc

            new_state = "failed" if error else "done"
            item_doc["state"] = new_state
            item_doc["finished_at"] = now
            item_doc["updated_at"] = now
            item_doc["error"] = sanitize_text(error or "", max_len=300)
            item_doc["error_detail"] = sanitize_text(error_detail or "", max_len=600)
            if error:
                for st in item_doc.get("steps") or []:
                    if st["state"] == "running":
                        st["state"] = "failed"
                        st["finished_at"] = now
                    elif st["state"] == "pending":
                        st["state"] = "skipped"
                        st["finished_at"] = now

            db.execute(
                "UPDATE batch_items SET state=?, document=? WHERE id=?",
                (new_state, json.dumps(item_doc, ensure_ascii=False), item_id),
            )

            # Honor failure_policy if failed
            failure_policy = (run_doc.get("runtime_policy") or {}).get(
                "failure_policy", "continue_on_error"
            )
            if error and failure_policy == "pause_on_error":
                run_doc["state"] = "paused"
                run_doc["pause_requested"] = True
                run_doc["status_note"] = f"因任务失败自动暂停：{item_doc['label']}"
            elif error and failure_policy == "stop_on_error":
                # Skip all remaining queued items
                rem_rows = db.execute(
                    "SELECT id, document FROM batch_items WHERE run_id=? AND state IN ('pending','queued')",
                    (run_id,),
                ).fetchall()
                for rem_id, rem_raw in rem_rows:
                    rem_doc = json.loads(rem_raw)
                    rem_doc["state"] = "skipped"
                    rem_doc["finished_at"] = now
                    rem_doc["updated_at"] = now
                    for st in rem_doc.get("steps") or []:
                        if st["state"] == "pending":
                            st["state"] = "skipped"
                    db.execute(
                        "UPDATE batch_items SET state=?, document=? WHERE id=?",
                        ("skipped", json.dumps(rem_doc, ensure_ascii=False), rem_id),
                    )
                run_doc["status_note"] = f"遇错即停：{item_doc['label']} 失败，已跳过其余任务"

            items = self._load_items(db, run_id)
            run_doc["active_item_id"] = None
            run_doc["active_step_id"] = None
            run_doc["summary"] = _summarize_items(items)
            run_doc["updated_at"] = now
            db.execute(
                "UPDATE batch_runs SET state=?, updated_at=?, document=? WHERE id=?",
                (run_doc["state"], now, json.dumps(run_doc, ensure_ascii=False), run_id),
            )
            self._record_plan_last_run(db, run_doc.get("plan_id"), run_id, run_doc["state"], now)
            return item_doc

    def finalize_run_if_complete(self, run_id: str) -> dict[str, Any]:
        now = shanghai_now_iso()
        with self.connection(write=True) as db:
            rrow = db.execute(
                "SELECT document FROM batch_runs WHERE id=?", (run_id,)
            ).fetchone()
            if not rrow:
                raise KeyError(run_id)
            run_doc = json.loads(rrow[0])
            items = self._load_items(db, run_id)
            summary = _summarize_items(items)
            run_doc["summary"] = summary

            if run_doc["state"] in ("cancelled", "paused") or run_doc.get("pause_requested"):
                if run_doc.get("pause_requested") and run_doc["state"] != "cancelled":
                    # If no items remain pending/queued/paused/running, still finish cleanly.
                    remaining = any(
                        it["state"] in ("pending", "queued", "running", "paused")
                        for it in items
                    )
                    if remaining:
                        run_doc["state"] = "paused"
                        run_doc["active_item_id"] = None
                        run_doc["active_step_id"] = None
                        run_doc["status_note"] = "已暂停，可随时继续或跳过单条任务"
                        run_doc["updated_at"] = now
                        db.execute(
                            "UPDATE batch_runs SET state=?, updated_at=?, document=? WHERE id=?",
                            ("paused", now, json.dumps(run_doc, ensure_ascii=False), run_id),
                        )
                        self._record_plan_last_run(db, run_doc.get("plan_id"), run_id, "paused", now)
                        return {**run_doc, "items": items}
                else:
                    return {**run_doc, "items": items}

            if any(it["state"] in ("pending", "queued", "running", "paused") for it in items):
                return {**run_doc, "items": items}

            failed_n = summary["failed"]
            done_n = summary["done"]
            if failed_n > 0 and done_n > 0:
                final_state = "partial_failed"
                note = f"批次完成（{done_n} 成功，{failed_n} 失败，可一键仅重试失败项）"
            elif failed_n > 0:
                final_state = "failed"
                note = f"批次执行失败（共 {failed_n} 项失败）"
            else:
                final_state = "done"
                note = f"全部完成（共 {done_n} 项成功）"

            run_doc["state"] = final_state
            run_doc["pause_requested"] = False
            run_doc["active_item_id"] = None
            run_doc["active_step_id"] = None
            run_doc["finished_at"] = now
            run_doc["updated_at"] = now
            run_doc["status_note"] = note
            db.execute(
                "UPDATE batch_runs SET state=?, updated_at=?, document=? WHERE id=?",
                (final_state, now, json.dumps(run_doc, ensure_ascii=False), run_id),
            )
            self._record_plan_last_run(db, run_doc.get("plan_id"), run_id, final_state, now)
            return {**run_doc, "items": items}

    # ── User Control Operations (Pause / Resume / Cancel / Skip / Retry) ────

    def pause_run(self, run_id: str) -> dict[str, Any]:
        now = shanghai_now_iso()
        with self.connection(write=True) as db:
            rrow = db.execute(
                "SELECT document FROM batch_runs WHERE id=?", (run_id,)
            ).fetchone()
            if not rrow:
                raise KeyError(run_id)
            run_doc = json.loads(rrow[0])
            if run_doc["state"] not in ("queued", "running"):
                raise ValueError("仅排队中或运行中的批次可以暂停")
            items = self._load_items(db, run_id)
            has_running = any(it["state"] == "running" for it in items)
            run_doc["state"] = "paused"
            run_doc["pause_requested"] = True
            run_doc["status_note"] = (
                "已请求暂停，当前步骤完成后立即暂停（已产出进度会完整保留）"
                if has_running
                else "已暂停，等待手动继续"
            )
            run_doc["updated_at"] = now
            run_doc["summary"] = _summarize_items(items)
            db.execute(
                "UPDATE batch_runs SET state=?, updated_at=?, document=? WHERE id=?",
                ("paused", now, json.dumps(run_doc, ensure_ascii=False), run_id),
            )
            self._record_plan_last_run(db, run_doc.get("plan_id"), run_id, "paused", now)
            return {**run_doc, "items": items}

    def resume_run(self, run_id: str) -> dict[str, Any]:
        now = shanghai_now_iso()
        with self.connection(write=True) as db:
            rrow = db.execute(
                "SELECT document FROM batch_runs WHERE id=?", (run_id,)
            ).fetchone()
            if not rrow:
                raise KeyError(run_id)
            run_doc = json.loads(rrow[0])
            if run_doc["state"] != "paused":
                raise ValueError("仅已暂停的批次可以继续执行")
            items = self._load_items(db, run_id)
            for it in items:
                if it["state"] == "paused":
                    it["state"] = "queued"
                    it["updated_at"] = now
                    db.execute(
                        "UPDATE batch_items SET state=?, document=? WHERE id=?",
                        ("queued", json.dumps(it, ensure_ascii=False), it["id"]),
                    )
            run_doc["state"] = "queued"
            run_doc["pause_requested"] = False
            run_doc["status_note"] = "已恢复串行执行队列"
            run_doc["updated_at"] = now
            run_doc["summary"] = _summarize_items(items)
            db.execute(
                "UPDATE batch_runs SET state=?, updated_at=?, document=? WHERE id=?",
                ("queued", now, json.dumps(run_doc, ensure_ascii=False), run_id),
            )
            self._record_plan_last_run(db, run_doc.get("plan_id"), run_id, "queued", now)
            res = {**run_doc, "items": items}
        self.wake()
        return res

    def cancel_run(self, run_id: str) -> dict[str, Any]:
        now = shanghai_now_iso()
        was_running = False
        with self.connection(write=True) as db:
            rrow = db.execute(
                "SELECT document FROM batch_runs WHERE id=?", (run_id,)
            ).fetchone()
            if not rrow:
                raise KeyError(run_id)
            run_doc = json.loads(rrow[0])
            if run_doc["state"] not in ("queued", "running", "paused"):
                raise ValueError("只能中止排队中、运行中或已暂停的批次")
            items = self._load_items(db, run_id)
            for it in items:
                if it["state"] == "running":
                    was_running = True
                if it["state"] in ("pending", "queued", "running", "paused"):
                    it["state"] = "cancelled"
                    it["finished_at"] = now
                    it["updated_at"] = now
                    it["error"] = "批次已被手动中止"
                    for st in it.get("steps") or []:
                        if st["state"] in ("pending", "running"):
                            st["state"] = "cancelled"
                            st["finished_at"] = now
                    db.execute(
                        "UPDATE batch_items SET state=?, document=? WHERE id=?",
                        ("cancelled", json.dumps(it, ensure_ascii=False), it["id"]),
                    )
            run_doc["state"] = "cancelled"
            run_doc["pause_requested"] = False
            run_doc["active_item_id"] = None
            run_doc["active_step_id"] = None
            run_doc["finished_at"] = now
            run_doc["updated_at"] = now
            run_doc["status_note"] = "批次已手动中止（已完成的成片与投稿记录仍保留）"
            run_doc["summary"] = _summarize_items(items)
            db.execute(
                "UPDATE batch_runs SET state=?, updated_at=?, document=? WHERE id=?",
                ("cancelled", now, json.dumps(run_doc, ensure_ascii=False), run_id),
            )
            self._record_plan_last_run(db, run_doc.get("plan_id"), run_id, "cancelled", now)
            res = {**run_doc, "items": items}
        if was_running:
            self._terminate_worker()
        return res

    def delete_run(self, run_id: str) -> dict[str, Any]:
        with self.connection(write=True) as db:
            rrow = db.execute(
                "SELECT document FROM batch_runs WHERE id=?", (run_id,)
            ).fetchone()
            if not rrow:
                raise KeyError(run_id)
            run_doc = json.loads(rrow[0])
            if run_doc.get("state") in LIVE_RUN_STATES:
                raise ValueError("运行中、排队中或已暂停的批次无法删除，请先中止整批")
            db.execute("DELETE FROM batch_items WHERE run_id=?", (run_id,))
            db.execute("DELETE FROM batch_runs WHERE id=?", (run_id,))
            self._refresh_plan_last_run(db, run_doc.get("plan_id"))
        try:
            self.run_log_path(run_id).unlink(missing_ok=True)
        except OSError:
            pass
        return run_doc

    def delete_finished_runs(self) -> list[str]:
        removed_ids: list[str] = []
        affected_plan_ids: set[str] = set()
        with self.connection(write=True) as db:
            rows = db.execute(
                "SELECT id, plan_id, state FROM batch_runs ORDER BY created_at DESC"
            ).fetchall()
            for rid, plan_id, state in rows:
                if state in LIVE_RUN_STATES:
                    continue
                db.execute("DELETE FROM batch_items WHERE run_id=?", (rid,))
                db.execute("DELETE FROM batch_runs WHERE id=?", (rid,))
                removed_ids.append(str(rid))
                if plan_id:
                    affected_plan_ids.add(str(plan_id))
            for pid in affected_plan_ids:
                self._refresh_plan_last_run(db, pid)
        for rid in removed_ids:
            try:
                self.run_log_path(rid).unlink(missing_ok=True)
            except OSError:
                pass
        return removed_ids

    def skip_item(self, run_id: str, item_id: str) -> dict[str, Any]:
        now = shanghai_now_iso()
        with self.connection(write=True) as db:
            irow = db.execute(
                "SELECT document FROM batch_items WHERE id=? AND run_id=?",
                (item_id, run_id),
            ).fetchone()
            if not irow:
                raise KeyError(item_id)
            item_doc = json.loads(irow[0])
            if item_doc["state"] not in ("pending", "queued", "paused", "failed"):
                raise ValueError("仅排队中、已暂停或失败的子任务可以跳过")
            item_doc["state"] = "skipped"
            item_doc["finished_at"] = now
            item_doc["updated_at"] = now
            for st in item_doc.get("steps") or []:
                if st["state"] in ("pending", "failed"):
                    st["state"] = "skipped"
                    st["finished_at"] = now
            db.execute(
                "UPDATE batch_items SET state=?, document=? WHERE id=?",
                ("skipped", json.dumps(item_doc, ensure_ascii=False), item_id),
            )
        return self.finalize_run_if_complete(run_id)

    def retry_failed(
        self, run_id: str, *, item_ids: list[str] | None = None
    ) -> dict[str, Any]:
        now = shanghai_now_iso()
        target_set = set(item_ids) if item_ids else None
        with self.connection(write=True) as db:
            rrow = db.execute(
                "SELECT document FROM batch_runs WHERE id=?", (run_id,)
            ).fetchone()
            if not rrow:
                raise KeyError(run_id)
            run_doc = json.loads(rrow[0])
            items = self._load_items(db, run_id)
            retried = 0
            for it in items:
                if target_set is not None and it["id"] not in target_set:
                    continue
                eligible = ("failed", "cancelled", "skipped") if target_set else ("failed", "cancelled")
                if it["state"] not in eligible:
                    continue
                retried += 1
                it["state"] = "queued"
                it["error"] = ""
                it["error_detail"] = ""
                it["finished_at"] = None
                it["updated_at"] = now
                for st in it.get("steps") or []:
                    if st["state"] != "done":
                        st["state"] = "pending"
                        st["error"] = ""
                        st["detail"] = ""
                        st["finished_at"] = None
                db.execute(
                    "UPDATE batch_items SET state=?, document=? WHERE id=?",
                    ("queued", json.dumps(it, ensure_ascii=False), it["id"]),
                )
            if retried == 0:
                raise ValueError("当前批次没有可重试的失败或已取消任务")

            if run_doc["state"] != "running":
                run_doc["state"] = "queued"
            run_doc["pause_requested"] = False
            run_doc["finished_at"] = None
            run_doc["error"] = ""
            run_doc["status_note"] = f"已重新入队 {retried} 项任务（保留已完成步骤）"
            run_doc["summary"] = _summarize_items(items)
            run_doc["updated_at"] = now
            db.execute(
                "UPDATE batch_runs SET state=?, updated_at=?, document=? WHERE id=?",
                (run_doc["state"], now, json.dumps(run_doc, ensure_ascii=False), run_id),
            )
            self._record_plan_last_run(db, run_doc.get("plan_id"), run_id, run_doc["state"], now)
            res = {**run_doc, "items": items}
        self.wake()
        return res

    def recover_interrupted_on_startup(self) -> None:
        """Called by the worker at startup under exclusive lock to mark crashed items cleanly."""
        now = shanghai_now_iso()
        with self.connection(write=True) as db:
            rows = db.execute(
                "SELECT id, run_id, document FROM batch_items WHERE state='running'"
            ).fetchall()
            affected_runs: set[str] = set()
            for item_id, run_id, raw in rows:
                doc = json.loads(raw)
                doc["state"] = "failed"
                doc["finished_at"] = now
                doc["updated_at"] = now
                doc["error"] = "后台批量任务进程意外中断，可点击“重试失败项”断点续跑。"
                for st in doc.get("steps") or []:
                    if st["state"] == "running":
                        st["state"] = "failed"
                        st["finished_at"] = now
                db.execute(
                    "UPDATE batch_items SET state=?, document=? WHERE id=?",
                    ("failed", json.dumps(doc, ensure_ascii=False), item_id),
                )
                affected_runs.add(run_id)
        for run_id in affected_runs:
            self.finalize_run_if_complete(run_id)

    # ── Logging Helpers ─────────────────────────────────────────────────────

    def run_log_path(self, run_id: str) -> Path:
        safe = "".join(c for c in run_id if c.isalnum() or c in ("_", "-"))
        return self.logs_dir / f"{safe}.log"

    def append_log(self, run_id: str, message: str, *, item_seq: int | None = None) -> None:
        ts = shanghai_now_iso()[11:19]
        prefix = f"[{ts}]" if item_seq is None else f"[{ts}] [#{item_seq}]"
        line = f"{prefix} {sanitize_text(message, max_len=1000)}\n"
        try:
            with self.run_log_path(run_id).open("a", encoding="utf-8") as fh:
                fh.write(line)
        except OSError:
            pass

    def read_logs(self, run_id: str, *, lines: int = 120) -> str:
        from pipeline_tasks import _read_file_tail_lines

        path = self.run_log_path(run_id)
        limit = max(1, min(lines, 500))
        content = _read_file_tail_lines(path, limit)
        if not content:
            return ""
        tail = "\n".join(content)
        return sanitize_text(tail, max_len=32000)

    # ── Worker Process Lifecycle ────────────────────────────────────────────

    def _terminate_worker(self) -> None:
        pids: list[int] = []
        with self._dispatch:
            if self._process is not None and self._process.poll() is None:
                pids.append(self._process.pid)
        if self.pid_file.is_file():
            try:
                pid = int(self.pid_file.read_text(encoding="utf-8").strip())
                if pid > 0 and pid not in pids:
                    pids.append(pid)
            except (OSError, ValueError):
                pass
        for pid in pids:
            try:
                os.killpg(pid, signal.SIGTERM)
            except OSError:
                try:
                    os.kill(pid, signal.SIGTERM)
                except OSError:
                    pass

        if pids:
            def _escalate(target_pids: list[int]) -> None:
                deadline = time.monotonic() + 3.0
                remaining = list(target_pids)
                while remaining and time.monotonic() < deadline:
                    alive = []
                    for pid in remaining:
                        try:
                            os.kill(pid, 0)
                            alive.append(pid)
                        except OSError:
                            pass
                    if not alive:
                        return
                    remaining = alive
                    time.sleep(0.2)
                for pid in remaining:
                    try:
                        os.killpg(pid, signal.SIGKILL)
                    except OSError:
                        try:
                            os.kill(pid, signal.SIGKILL)
                        except OSError:
                            pass

            threading.Thread(target=_escalate, args=(pids,), daemon=True).start()

    def has_runnable_runs(self) -> bool:
        with self.connection() as db:
            row = db.execute(
                "SELECT 1 FROM batch_runs WHERE state IN ('queued','running') LIMIT 1"
            ).fetchone()
            return row is not None

    def wake(self) -> None:
        if not self._auto_spawn_worker:
            return
        runner_path = Path(__file__).with_name("batch_runner.py").resolve()
        if not runner_path.is_file():
            return
        with self._dispatch:
            if self._process is not None and self._process.poll() is None:
                return
            log_path = self.directory / "worker.log"
            try:
                from maintenance import rotate_log_if_needed

                rotate_log_if_needed(log_path)
            except Exception:
                pass
            with log_path.open("a", encoding="utf-8") as log:
                process = subprocess.Popen(
                    [sys.executable, "-u", str(runner_path), str(self.directory)],
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    stdin=subprocess.DEVNULL,
                    start_new_session=True,
                )
            self._process = process

        def _reap() -> None:
            result = process.wait()
            try:
                if not self.db.is_file():
                    return
                if result == 0:
                    self._crash_streak = 0
                    self.recover_if_needed()
                    return
                if not self.has_runnable_runs():
                    self._crash_streak = 0
                    return
                cancelled_sig = result in (
                    -signal.SIGTERM,
                    -signal.SIGKILL,
                    128 + signal.SIGTERM,
                    128 + signal.SIGKILL,
                )
                if cancelled_sig:
                    self._crash_streak = 0
                    self.wake()
                    return
                self._crash_streak += 1
                if self._crash_streak > self._max_crashes:
                    for run in self.list_runs(limit=20):
                        if run["state"] in ("queued", "running"):
                            for it in run.get("items") or []:
                                if it["state"] in ("queued", "running"):
                                    self.finish_item(
                                        run["id"],
                                        it["id"],
                                        error="批量任务后台 Worker 连续异常退出，已暂停自动重试，请查看日志后手动重试。",
                                    )
                            self.finalize_run_if_complete(run["id"])
                    return
                time.sleep(min(10.0, 0.5 * (2 ** (self._crash_streak - 1))))
                self.wake()
            except (sqlite3.Error, OSError):
                return

        threading.Thread(target=_reap, daemon=True).start()

    def recover_if_needed(self) -> None:
        if self.has_runnable_runs():
            self.wake()
