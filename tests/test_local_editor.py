import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from editorial import save_json
from local_editor import create_app
from pipeline_tasks import TaskStore


class LocalEditorTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root_dir = Path(root.name)
        self.eid = "2026-12-03_012345abcdef"
        self.folder = self.root_dir / "2026-12-03" / "012345abcdef"
        save_json(
            self.folder / "brief.json",
            {
                "date": "2026-12-03",
                "digest_url": "https://example.org/daily/",
                "stories": [
                    {
                        "id": "news-001",
                        "topic": "机器人研究",
                        "source": "论文",
                        "url": "https://example.org/paper",
                        "facts": ["作者报告了结果"],
                    }
                ],
            },
        )
        save_json(
            self.folder / "script.json",
            {
                "stories": [
                    {
                        "id": "news-001",
                        "headline": "机器人研究",
                        "deck": "摘要",
                        "highlights": ["结果"],
                        "narration": ["作者报告了结果。"],
                    }
                ]
            },
        )
        self.client = TestClient(create_app(root.name))
        self.url = f"/api/edition/{self.eid}"
        self.headers = {"X-Editor": "studio"}

    def test_edit_conflict_and_restore(self):
        self.assertEqual(
            self.client.get("/api/library").json()["editions"][0]["id"], self.eid
        )
        original = self.client.get(self.url).json()
        data = {"previous": "作者报告了结果。", "text": "论文作者报告了新的研究结果。"}
        url = self.url + "/news-001"
        self.assertEqual(self.client.put(url, json=data).status_code, 403)
        self.assertEqual(
            self.client.put(url, json=data, headers=self.headers).status_code, 200
        )
        changed = self.client.get(self.url).json()
        self.assertEqual(changed["stories"][0]["text"], data["text"])
        self.assertIsNone(changed["stories"][0]["audio"])
        self.assertNotEqual(original["version"], changed["version"])
        self.assertEqual(
            self.client.put(
                url, json={**data, "text": "另一份文案"}, headers=self.headers
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.post(
                "/api/jobs",
                json={
                    "kind": "render",
                    "edition": self.eid,
                    "version": original["version"],
                },
                headers=self.headers,
            ).status_code,
            409,
        )
        self.client.put(
            url,
            json={"previous": data["text"], "text": data["previous"]},
            headers=self.headers,
        )
        self.assertEqual(self.client.get(self.url).json(), original)

    def test_delete_edition_guards_and_cleanup(self):
        # Add a second edition on the same date to verify parent day dir preservation vs removal
        eid_same_day = "2026-12-03_fedcba987654"
        folder_same_day = self.root_dir / "2026-12-03" / "fedcba987654"
        save_json(
            folder_same_day / "brief.json",
            {
                "date": "2026-12-03",
                "digest_url": "https://example.org/daily/",
                "stories": [
                    {
                        "id": "news-001",
                        "topic": "芯片进展",
                        "source": "报道",
                        "url": "https://example.org/chip",
                        "facts": ["发布新品"],
                    }
                ],
            },
        )
        save_json(
            folder_same_day / "script.json",
            {
                "stories": [
                    {
                        "id": "news-001",
                        "headline": "芯片进展",
                        "deck": "摘要",
                        "highlights": ["新品"],
                        "narration": ["发布新品。"],
                    }
                ]
            },
        )
        # Add an edition on another channel ("dev") to verify multi-channel deletion
        dev_eid = "2026-12-04_aaaaaaaaaaaa"
        dev_folder = self.root_dir / ".channels" / "dev" / "2026-12-04" / "aaaaaaaaaaaa"
        save_json(
            dev_folder / "brief.json",
            {
                "date": "2026-12-04",
                "channel": "dev",
                "digest_url": "https://example.org/dev/",
                "stories": [
                    {
                        "id": "news-001",
                        "topic": "开源发布",
                        "source": "GitHub",
                        "url": "https://example.org/oss",
                        "facts": ["发布新版本"],
                    }
                ],
            },
        )
        save_json(
            dev_folder / "script.json",
            {
                "stories": [
                    {
                        "id": "news-001",
                        "headline": "开源发布",
                        "deck": "摘要",
                        "highlights": ["新版本"],
                        "narration": ["发布新版本。"],
                    }
                ]
            },
        )

        # Security header & 404 guards
        self.assertEqual(self.client.delete(self.url).status_code, 403)
        self.assertEqual(
            self.client.delete("/api/edition/nonexistent", headers=self.headers).status_code,
            404,
        )
        self.assertEqual(
            self.client.delete(
                "/api/edition/2026-12-09_abcdef012345", headers=self.headers
            ).status_code,
            404,
        )

        # Active task guard (409)
        store = TaskStore(self.root_dir)
        failed_task = store.enqueue(
            {
                "kind": "publish_bilibili",
                "day": "2026-12-03",
                "edition": self.eid,
            }
        )
        store.finish(failed_task["id"], error="模拟投稿失败")
        other_task = store.enqueue(
            {
                "kind": "prepare",
                "day": "2026-12-03",
            }
        )
        store.finish(other_task["id"], result={"edition": eid_same_day})

        with patch.object(TaskStore, "wake"):
            live_task = store.enqueue(
                {
                    "kind": "render",
                    "day": "2026-12-03",
                    "edition": self.eid,
                    "version": "v1",
                    "story": "",
                }
            )
            self.assertEqual(
                self.client.delete(self.url, headers=self.headers).status_code, 409
            )
            store.cancel(live_task["id"])

            # Unmaterialized active prepare for same day also guards against race
            same_day_prepare = store.enqueue({"kind": "prepare", "day": "2026-12-03"})
            self.assertEqual(
                self.client.delete(self.url, headers=self.headers).status_code, 409
            )
            store.cancel(same_day_prepare["id"])

            # Now deletion succeeds and cleans up edition folder + associated tasks
            res = self.client.delete(self.url, headers=self.headers)
            self.assertEqual(res.status_code, 200)
            body = res.json()
            self.assertEqual(body["deleted"], self.eid)
            self.assertFalse(self.folder.exists())
            # Parent day dir remains because eid_same_day still lives in it
            self.assertTrue((self.root_dir / "2026-12-03").is_dir())
            self.assertEqual([e["id"] for e in body["editions"]], [eid_same_day])
            task_ids = [t["id"] for t in body["tasks"]]
            self.assertNotIn(failed_task["id"], task_ids)
            self.assertNotIn(live_task["id"], task_ids)
            self.assertIn(other_task["id"], task_ids)

            # Deleting the remaining edition on 2026-12-03 also removes empty parent day dir
            res2 = self.client.delete(
                f"/api/edition/{eid_same_day}", headers=self.headers
            )
            self.assertEqual(res2.status_code, 200)
            self.assertEqual(res2.json()["editions"], [])
            self.assertFalse((self.root_dir / "2026-12-03").exists())

            # Deleting edition on another channel works via ?channel=dev
            dev_res = self.client.delete(
                f"/api/edition/{dev_eid}?channel=dev", headers=self.headers
            )
            self.assertEqual(dev_res.status_code, 200)
            self.assertEqual(dev_res.json()["channel"], "dev")
            self.assertEqual(dev_res.json()["editions"], [])
            self.assertFalse(dev_folder.exists())
            self.assertFalse((self.root_dir / ".channels" / "dev" / "2026-12-04").exists())
