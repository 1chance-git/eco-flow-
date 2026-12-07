"""BLOCK GROK-SUPABASE-FINAL: the static build compiles in only the PUBLIC Supabase URL + publishable anon key; a secret key is refused."""
import base64
import json
import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "frontend" / "snapshot" / "build.sh"


def jwt(role: str) -> str:
    seg = base64.urlsafe_b64encode(json.dumps({"role": role}).encode()).decode().rstrip("=")
    return f"hdr.{seg}.sig"


def run_build(tmp_path, env_extra):
    fake = tmp_path / "fake_esbuild"
    fake.write_text('#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "$ARGS_OUT"\nexit 3\n')
    fake.chmod(0o755)
    out = tmp_path / "out"
    args_out = tmp_path / "args.txt"
    env = {k: v for k, v in os.environ.items() if not k.startswith("NEXT_PUBLIC_")}
    env.update({"ARGS_OUT": str(args_out), **env_extra})
    p = subprocess.run(["bash", str(BUILD), str(out), str(fake), "standalone"], cwd=ROOT, env=env, capture_output=True, text=True)
    return p, args_out.read_text() if args_out.exists() else ""


def defines(args: str) -> dict:
    return {a.split("=", 1)[0].removeprefix("--define:"): a.split("=", 1)[1] for a in args.splitlines() if a.startswith("--define:")}


def test_url_and_publishable_anon_key_are_compiled_in_as_json_strings(tmp_path):
    key = jwt("anon")
    p, args = run_build(tmp_path, {"NEXT_PUBLIC_SUPABASE_URL": "https://proj.supabase.co", "NEXT_PUBLIC_SUPABASE_ANON_KEY": key, "NEXT_PUBLIC_GROK_DIGEST_TABLE": "grok_digests"})
    d = defines(args)
    assert d["process.env.NEXT_PUBLIC_SUPABASE_URL"] == json.dumps("https://proj.supabase.co")
    assert d["process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY"] == json.dumps(key) and d["process.env.NEXT_PUBLIC_GROK_DIGEST_TABLE"] == '"grok_digests"'
    assert "::error::" not in p.stderr and key not in p.stdout + p.stderr                        # never printed


@pytest.mark.parametrize("secret", [jwt("service_role"), "sb_secret_abcdef123"])
def test_a_service_role_or_secret_key_is_refused_never_embedded_never_printed(tmp_path, secret):
    p, args = run_build(tmp_path, {"NEXT_PUBLIC_SUPABASE_URL": "https://proj.supabase.co", "NEXT_PUBLIC_SUPABASE_ANON_KEY": secret})
    assert defines(args)["process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY"] == '""'
    assert secret not in args and secret not in p.stdout + p.stderr and "::error::" in p.stderr and "service-role" in p.stderr


def test_missing_env_still_defines_empty_strings_so_the_bundle_never_references_an_undefined_process_env(tmp_path):
    p, args = run_build(tmp_path, {})
    d = defines(args)
    assert [d[f"process.env.NEXT_PUBLIC_{k}"] for k in ("SUPABASE_URL", "SUPABASE_ANON_KEY", "GROK_DIGEST_TABLE")] == ['""', '""', '""']


def test_workflow_injects_exactly_the_public_values_and_never_the_service_role():
    wf = (ROOT / ".github" / "workflows" / "deploy-radar.yml").read_text()
    assert "NEXT_PUBLIC_SUPABASE_URL: ${{ secrets.NEXT_PUBLIC_SUPABASE_URL }}" in wf and "NEXT_PUBLIC_SUPABASE_ANON_KEY: ${{ secrets.NEXT_PUBLIC_SUPABASE_ANON_KEY }}" in wf
    assert "service_role" not in wf.lower() and "SERVICE_ROLE" not in wf
