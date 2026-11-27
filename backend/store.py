"""Persistent JSON configuration store for managed batch services."""

from __future__ import annotations

import json
import os
from pathlib import Path
import threading
from typing import List

from .models import ServiceConfig


class ServiceStore:
    def __init__(self, data_file: Path) -> None:
        self.data_file = data_file
        self._lock = threading.RLock()
        self.data_file.parent.mkdir(parents=True, exist_ok=True)

    def load_all(self) -> List[ServiceConfig]:
        with self._lock:
            if not self.data_file.exists():
                return []
            try:
                raw = json.loads(self.data_file.read_text(encoding="utf-8"))
                items = raw.get("services", []) if isinstance(raw, dict) else raw
                services = [ServiceConfig.model_validate(item) for item in items]
                services.sort(key=lambda s: s.sort_order)
                for idx, svc in enumerate(services):
                    svc.sort_order = idx
                return services
            except Exception as exc:
                print(f"[ServiceStore] Warning: failed to load {self.data_file}: {exc}")
                return []

    def save_all(self, services: List[ServiceConfig]) -> None:
        with self._lock:
            ordered = sorted(services, key=lambda s: s.sort_order)
            for idx, svc in enumerate(ordered):
                svc.sort_order = idx
            payload = {
                "version": 1,
                "services": [svc.model_dump(mode="json") for svc in ordered],
            }
            tmp_file = self.data_file.with_suffix(".json.tmp")
            tmp_file.write_text(
                json.dumps(payload, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            os.replace(tmp_file, self.data_file)
