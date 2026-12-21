import base64
import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
from fastapi.testclient import TestClient

import youtube_publish as youtube
from editorial import Brief, Script, save_json
from local_editor import create_app, titles_path_for
from pipeline_tasks import TaskStore, drain
from program_audio import load_program
from video_targets import TARGETS

VIDEO_ID = "abcDEF012_-"
SESSION = f"{youtube.UPLOAD_BASE}/videos?upload_id=test-session"
HEADERS = {"X-Editor": "studio"}


class YouTubePublishTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        temp = Path(self.temp.name)
        self.env_file = temp / ".env"
        self.env_file.write_text("", encoding="utf-8")
        self.root = temp / "output"
        self.folder = self.root / "2026-12-08" / "012345abcdef"
        self.eid = "2026-12-08_012345abcdef"
        self.folder.mkdir(parents=True)
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "STUDIO_CACHE_DIR": str(temp / "cache"),
                    "STUDIO_YOUTUBE_CLIENT_ID": "fake-client-id",
                    "STUDIO_YOUTUBE_CLIENT_SECRET": "fake-client-secret",
                    "STUDIO_YOUTUBE_REDIRECT_URI": youtube.DEFAULT_REDIRECT,
                    "STUDIO_WORKER_IDLE_SECONDS": "0",
                },
            )
        )
        self.enterContext(patch("pipeline_tasks._sync_env_file", return_value=set()))
        brief = Brief.model_validate(
            {
                "date": "2026-12-08",
                "stories": [
                    {
                        "id": "news-1",
                        "topic": "Example",
                        "section": "要闻",
                        "source": "Example",
                        "url": "https://example.com",
                        "facts": ["A fact"],
                    }
                ],
            }
        )
        script = Script.model_validate(
            {
                "stories": [
                    {
                        "id": "news-1",
                        "headline": "Example story",
                        "deck": "The story",
                        "highlights": ["A fact"],
                        "narration": ["Here is the story."],
                        "beats": [{"shot": "source", "graphic": "evidence"}],
                    }
                ]
            }
        )
        save_json(self.folder / "brief.json", brief.model_dump(mode="json"))
        save_json(self.folder / "script.en.json", script.model_dump(mode="json"))
        self.version = TARGETS["youtube"].render_inputs(
            brief, script.check_sources(brief), load_program(self.root)
        )[3]
        self.place = self.folder / ".editor" / "renders" / self.version
        save_json(
            self.place / "quality.json",
            {"target": "youtube", "dimensions": [1920, 1080], "duration_seconds": 40.0},
        )
        self.chapters = [{"start": i * 10, "title": f"Part {i + 1}"} for i in range(3)]
        save_json(self.place / "chapters.json", self.chapters)
        (self.place / "video.mp4").write_bytes(b"0123456789")
        (self.place / "cover.jpg").write_bytes(b"example image")
        self.pack = {
            "selected": "Example English title",
            "description_long": "A daily briefing.",
            "tags": ["AI", "ai", "tech news"],
        }
        save_json(titles_path_for(self.folder, "en"), self.pack)
        self.config = youtube.oauth_config()
        self.body = {
            "kind": "publish_youtube",
            "edition": self.eid,
            "version": self.version,
        }
        self.payload = {
            "connection_id": "connection-a",
            "snippet": youtube.make_snippet(self.pack, self.chapters),
        }

    def credentials(self, connection_id="connection-a"):
        path = Path(os.environ["STUDIO_CACHE_DIR"]) / "youtube" / "oauth.json"
        save_json(
            path,
            {
                "id": connection_id,
                "client_id": self.config.client_id,
                "refresh_token": "fake-refresh",
            },
        )
        return path

    def app_client(self):
        return TestClient(
            create_app(self.root, env_file=self.env_file),
            base_url="http://127.0.0.1:8740",
            headers=HEADERS,
        )

    def transport(self, handler):
        client_class = httpx.Client
        transport = httpx.MockTransport(handler)
        return patch.object(
            youtube.httpx,
            "Client",
            side_effect=lambda **kwargs: client_class(transport=transport, **kwargs),
        )

    def test_oauth_state_cookie_pkce_and_one_time_exchange(self):
        client = self.app_client()
        self.assertFalse(client.get("/api/youtube/status").json()["connected"])
        self.assertEqual(
            client.post(
                "/api/youtube/oauth/start", headers={"Origin": "https://other.example"}
            ).status_code,
            409,
        )
        start = client.post("/api/youtube/oauth/start")
        self.assertEqual(start.status_code, 200, start.text)
        self.assertIn("HttpOnly", start.headers["set-cookie"])
        self.assertIn("SameSite=lax", start.headers["set-cookie"])
        query = parse_qs(urlsplit(start.json()["url"]).query)
        self.assertEqual(query["scope"], [youtube.SCOPE])
        self.assertEqual(query["code_challenge_method"], ["S256"])
        state = query["state"][0]
        callback = youtube.CALLBACK_PATH
        with patch.object(youtube, "connect", wraps=youtube.connect) as connect:
            other_browser = self.app_client()
            response = other_browser.get(
                callback,
                params={"state": state, "code": "example"},
                follow_redirects=False,
            )
            self.assertIn("expired", response.headers["location"])
            connect.assert_not_called()

            def google(request):
                if str(request.url) == youtube.TOKEN_URL:
                    form = parse_qs(request.content.decode())
                    verifier = form["code_verifier"][0]
                    challenge = (
                        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
                        .rstrip(b"=")
                        .decode()
                    )
                    self.assertEqual(query["code_challenge"], [challenge])
                    self.assertEqual(form["client_secret"], ["fake-client-secret"])
                    return httpx.Response(
                        200,
                        json={
                            "access_token": "fake-access",
                            "refresh_token": "fake-refresh",
                            "scope": youtube.SCOPE,
                        },
                    )
                self.assertEqual(str(request.url).split("?", 1)[0], youtube.CHANNELS_URL)
                self.assertEqual(request.headers["authorization"], "Bearer fake-access")
                return httpx.Response(
                    200,
                    json={
                        "items": [
                            {
                                "id": "UC1234567890",
                                "snippet": {
                                    "title": "CueStudio EN",
                                    "customUrl": "@cuestudio",
                                    "thumbnails": {
                                        "default": {"url": "https://yt3.example/avatar.jpg"}
                                    },
                                },
                            }
                        ]
                    },
                )

            with self.transport(google):
                response = client.get(
                    callback,
                    params={"state": state, "code": "example"},
                    follow_redirects=False,
                )
                self.assertEqual(
                    response.headers["location"],
                    "/api/youtube/oauth/result?status=connected",
                )
                self.assertNotIn("example", response.text + str(response.headers))
                replay = client.get(
                    callback,
                    params={"state": state, "code": "example"},
                    follow_redirects=False,
                )
                self.assertIn("expired", replay.headers["location"])
            connect.assert_called_once()
        path = Path(os.environ["STUDIO_CACHE_DIR"]) / "youtube" / "oauth.json"
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        pending_path = Path(os.environ["STUDIO_CACHE_DIR"]) / "youtube" / "oauth_pending.json"
        self.assertFalse(pending_path.exists())
        self.assertEqual(
            client.get("/api/youtube/status").json(),
            {
                "configured": True,
                "connected": True,
                "channel": {
                    "id": "UC1234567890",
                    "title": "CueStudio EN",
                    "handle": "@cuestudio",
                    "thumbnail_url": "https://yt3.example/avatar.jpg",
                },
            },
        )
        self.assertFalse(
            client.post("/api/youtube/oauth/disconnect").json()["connected"]
        )
        self.assertFalse(path.exists())

    def test_job_uploads_privately_and_saves_receipt_without_duplicates(self):
        self.credentials()
        client = self.app_client()
        preview = client.get(
            f"/api/youtube/preview/{self.eid}", params={"version": self.version}
        )
        self.assertEqual(preview.status_code, 200, preview.text)
        self.assertTrue(preview.json()["has_cover"])
        self.assertEqual(preview.json()["snippet"]["tags"], ["AI", "tech news"])
        self.assertIn(
            "Chapters:\n00:00 Part 1", preview.json()["snippet"]["description"]
        )
        requests = []

        def google(request):
            requests.append((request.method, request.url.path))
            if str(request.url) == youtube.TOKEN_URL:
                self.assertEqual(
                    parse_qs(request.content.decode())["grant_type"], ["refresh_token"]
                )
                return httpx.Response(200, json={"access_token": "fake-access"})
            self.assertEqual(request.headers["authorization"], "Bearer fake-access")
            if request.url.params.get("uploadType") == "resumable":
                self.assertEqual(request.headers["x-upload-content-length"], "10")
                self.assertEqual(
                    json.loads(request.content),
                    {
                        "snippet": self.payload["snippet"],
                        "status": {"privacyStatus": "private"},
                    },
                )
                return httpx.Response(200, headers={"Location": SESSION})
            if request.method == "PUT":
                self.assertEqual(request.headers["content-range"], "bytes 0-9/10")
                self.assertEqual(request.content, b"0123456789")
                return httpx.Response(201, json={"id": VIDEO_ID})
            self.assertEqual(request.url.path, "/upload/youtube/v3/thumbnails")
            self.assertEqual(request.url.params["videoId"], VIDEO_ID)
            self.assertEqual(
                youtube.get_receipt(self.folder, self.version)["video_id"], VIDEO_ID
            )
            return httpx.Response(
                403, json={"error": {"errors": [{"reason": "forbidden"}]}}
            )

        submit = {
            **self.body,
            "publish": {
                "preview_key": preview.json()["preview_key"],
                "visibility": "public",
            },
        }
        with patch.object(TaskStore, "wake"), self.transport(google):
            first = client.post("/api/jobs", json=submit)
            self.assertEqual(first.status_code, 200, first.text)
            self.assertEqual(
                first.json()["id"], client.post("/api/jobs", json=submit).json()["id"]
            )
            drain(self.root)
        task = client.get("/api/tasks").json()[0]
        self.assertEqual(task["state"], "done", task)
        self.assertEqual({s["state"] for s in task["steps"].values()}, {"done"})
        receipt = task["result"]
        self.assertEqual(receipt["visibility"], "private")
        self.assertEqual(receipt["privacy_status"], "private")
        self.assertEqual(receipt["studio_url"], receipt["url"])
        self.assertIn("封面未上传", receipt["thumbnail_warning"])
        self.assertEqual(
            client.get(f"/api/edition/{self.eid}").json()["deliveries"]["youtube"][
                "published"
            ],
            receipt,
        )
        self.assertEqual(client.post("/api/jobs", json=submit).status_code, 409)
        self.assertEqual(
            youtube.publish(self.folder, self.version, self.payload), receipt
        )
        self.assertEqual(len(requests), 4)

    def test_rejects_unconfirmed_metadata_and_unrelated_render(self):
        self.credentials()
        client = self.app_client()
        preview_url = f"/api/youtube/preview/{self.eid}"
        stamp = client.get(preview_url, params={"version": self.version}).json()[
            "preview_key"
        ]
        save_json(
            titles_path_for(self.folder, "en"),
            {**self.pack, "selected": "Changed since preview"},
        )
        response = client.post(
            "/api/jobs", json={**self.body, "publish": {"preview_key": stamp}}
        )
        self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(
            client.get(preview_url, params={"version": "original"}).status_code, 422
        )
        save_json(
            self.place / "quality.json",
            {
                "target": "bilibili",
                "dimensions": [1920, 1080],
                "duration_seconds": 40.0,
            },
        )
        self.assertEqual(
            client.get(preview_url, params={"version": self.version}).status_code, 422
        )
        self.assertEqual(client.get("/api/tasks").json(), [])

    def test_retry_resumes_interrupted_upload(self):
        self.credentials()
        ranges = []

        def google(request):
            if str(request.url) == youtube.TOKEN_URL:
                return httpx.Response(200, json={"access_token": "fake-access"})
            if request.url.params.get("uploadType") == "resumable":
                self.assertFalse(ranges)
                return httpx.Response(200, headers={"Location": SESSION})
            if request.url.params.get("uploadType") == "media":
                return httpx.Response(200)
            value = request.headers["content-range"]
            ranges.append(value)
            if value == "bytes 0-3/10":
                return httpx.Response(308, headers={"Range": "bytes=0-3"})
            if value == "bytes 4-7/10" and ranges.count(value) == 1:
                raise httpx.ReadError("simulated dropped connection")
            if value == "bytes */10":
                return httpx.Response(308, headers={"Range": "bytes=0-7"})
            self.assertEqual(value, "bytes 8-9/10")
            self.assertEqual(request.content, b"89")
            return httpx.Response(200, json={"id": VIDEO_ID})

        with self.transport(google), patch.object(youtube, "CHUNK_SIZE", 4):
            with self.assertRaisesRegex(
                youtube.YouTubePublishError, "连接 YouTube 失败"
            ):
                youtube.publish(self.folder, self.version, self.payload)
            receipt = youtube.publish(self.folder, self.version, self.payload)
        self.assertEqual(
            ranges, ["bytes 0-3/10", "bytes 4-7/10", "bytes */10", "bytes 8-9/10"]
        )
        self.assertEqual(receipt["video_id"], VIDEO_ID)
        self.assertEqual(receipt["thumbnail_warning"], "")

    def test_unknown_final_result_never_starts_another_upload(self):
        self.credentials()
        calls = []

        def google(request):
            if str(request.url) == youtube.TOKEN_URL:
                return httpx.Response(200, json={"access_token": "fake-access"})
            calls.append(request.method)
            if request.method == "POST":
                return httpx.Response(200, headers={"Location": SESSION})
            if request.headers["content-range"] == "bytes */10":
                return httpx.Response(404)
            raise httpx.ReadError("lost response for final chunk")

        with self.transport(google):
            with self.assertRaisesRegex(
                youtube.YouTubePublishError, "连接 YouTube 失败"
            ):
                youtube.publish(self.folder, self.version, self.payload)
            with self.assertRaisesRegex(youtube.YouTubePublishError, "不会重复上传"):
                youtube.publish(self.folder, self.version, self.payload)
            self.credentials("connection-b")
            with self.assertRaisesRegex(youtube.YouTubePublishError, "原频道"):
                youtube.publish(
                    self.folder,
                    self.version,
                    {**self.payload, "connection_id": "connection-b"},
                )
        self.assertEqual(calls, ["POST", "PUT", "PUT"])

    def test_resumable_location_must_use_the_google_upload_endpoint(self):
        self.credentials()

        def google(request):
            if str(request.url) == youtube.TOKEN_URL:
                return httpx.Response(200, json={"access_token": "fake-access"})
            self.assertEqual(request.method, "POST")
            return httpx.Response(
                200,
                headers={
                    "Location": "https://other.example/upload/youtube/v3/videos?upload_id=x"
                },
            )

        with (
            self.transport(google),
            self.assertRaisesRegex(youtube.YouTubePublishError, "续传地址"),
        ):
            youtube.publish(self.folder, self.version, self.payload)

    def test_pending_oauth_survives_app_restart_and_maps_error_codes(self):
        first_client = self.app_client()
        start = first_client.post("/api/youtube/oauth/start")
        self.assertEqual(start.status_code, 200, start.text)
        state = parse_qs(urlsplit(start.json()["url"]).query)["state"][0]
        cookie_val = first_client.cookies.get("studio_youtube_oauth")
        self.assertEqual(cookie_val, state)
        pending_path = Path(os.environ["STUDIO_CACHE_DIR"]) / "youtube" / "oauth_pending.json"
        self.assertEqual(pending_path.stat().st_mode & 0o777, 0o600)

        # Simulate a fresh app instance handling the callback
        restarted_client = self.app_client()
        restarted_client.cookies.set(
            "studio_youtube_oauth", cookie_val, domain="127.0.0.1", path=youtube.CALLBACK_PATH
        )

        def google_invalid_client(request):
            return httpx.Response(401, json={"error": "invalid_client"})

        with self.transport(google_invalid_client):
            cb = restarted_client.get(
                youtube.CALLBACK_PATH,
                params={"state": state, "code": "bad-code"},
                follow_redirects=False,
            )
        self.assertEqual(
            cb.headers["location"], "/api/youtube/oauth/result?status=invalid_client"
        )
        page = restarted_client.get(cb.headers["location"])
        self.assertIn("Client ID", page.text)
        self.assertIn("Client Secret", page.text)

    def test_runtime_settings_validates_redirect_uri_and_dynamic_default(self):
        with patch.dict(os.environ, {"STUDIO_UI_PORT": "9123"}):
            client = self.app_client()
            bad = client.put(
                "/api/settings/runtime",
                json={"youtube_redirect_uri": "http://127.0.0.1:8740"},
            )
            self.assertEqual(bad.status_code, 422, bad.text)
            self.assertIn(youtube.CALLBACK_PATH, bad.text)
            self.assertEqual(
                youtube.default_redirect_uri(),
                f"http://127.0.0.1:9123{youtube.CALLBACK_PATH}",
            )

    def test_refresh_channel_info_and_invalid_grant_message(self):
        self.credentials()
        client = self.app_client()

        def google_channel(request):
            if str(request.url) == youtube.TOKEN_URL:
                return httpx.Response(200, json={"access_token": "fresh-access"})
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "id": "UC999",
                            "snippet": {"title": "My Channel", "customUrl": "@mych"},
                        }
                    ]
                },
            )

        with self.transport(google_channel):
            res = client.post("/api/youtube/oauth/refresh")
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["channel"]["title"], "My Channel")
        self.assertEqual(client.get("/api/youtube/status").json()["channel"]["id"], "UC999")

        def google_expired(request):
            return httpx.Response(400, json={"error": "invalid_grant"})

        with self.transport(google_expired):
            expired = client.post("/api/youtube/oauth/refresh")
        self.assertEqual(expired.status_code, 422, expired.text)
        self.assertIn("过期", expired.text)

    def test_oversized_thumbnail_is_compressed_before_upload(self):
        from PIL import Image

        # Create a high-entropy 1920x1080 image saved at quality=100 (> 2MB)
        noise = os.urandom(1920 * 1080 * 3)
        img = Image.frombytes("RGB", (1920, 1080), noise)
        cover_path = self.place / "cover.jpg"
        img.save(cover_path, format="JPEG", quality=100, subsampling=0)
        original_size = cover_path.stat().st_size
        self.assertGreater(original_size, youtube.MAX_THUMBNAIL_BYTES)

        compressed = youtube._prepare_thumbnail_bytes(cover_path)
        self.assertLessEqual(len(compressed), youtube.MAX_THUMBNAIL_BYTES)
        self.assertGreater(len(compressed), 0)
        # Ensure original rendered file on disk was left untouched
        self.assertEqual(cover_path.stat().st_size, original_size)

        self.credentials()
        uploaded = []

        def google(request):
            if str(request.url) == youtube.TOKEN_URL:
                return httpx.Response(200, json={"access_token": "fake-access"})
            if request.url.params.get("uploadType") == "resumable":
                return httpx.Response(200, headers={"Location": SESSION})
            if request.method == "PUT":
                return httpx.Response(201, json={"id": VIDEO_ID})
            uploaded.append(len(request.content))
            return httpx.Response(200)

        with self.transport(google):
            receipt = youtube.publish(self.folder, self.version, self.payload)
        self.assertEqual(receipt["thumbnail_warning"], "")
        self.assertEqual(len(uploaded), 1)
        self.assertLessEqual(uploaded[0], youtube.MAX_THUMBNAIL_BYTES)
