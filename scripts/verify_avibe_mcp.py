"""Exercise Avibe's MCP CLI and owner runtime using its upstream test fixture."""
import json
import os
from pathlib import Path


from tests.test_mcp_hub_runtime import _run, runtime
from vibe import mcp_cli


def test_bridge_round_trip(runtime, tmp_path, capfd):
    config = tmp_path / "bridge.json"
    config.write_text(json.dumps({
        "database": str(tmp_path / "bridge.sqlite"),
        "grants": {"avibe": ["smoke"], "peer": ["smoke"]},
    }))
    config.chmod(0o600)

    for principal in ("avibe", "peer"):
        registered = _run(runtime, "add", {"servers": [{
            "name": principal,
            "server": {
                "command": os.environ["BRIDGE_NODE"],
                "args": [os.environ["BRIDGE_CLI"], "mcp", str(config), principal],
            },
        }]})
        assert registered.get("toolCount", 0) >= 3, registered
        assert mcp_cli.main([principal, "--list", "--format", "json"]) == 0
        listed = json.loads(capfd.readouterr().out)
        assert {"send_message", "inbox_list", "reply"} <= {tool["name"] for tool in listed["tools"]}

    def call(principal, tool, arguments):
        code = mcp_cli.main([principal, tool, "--args-json", json.dumps(arguments)])
        captured = capfd.readouterr()
        assert code == 0, captured
        return json.loads(captured.out)["result"]["structuredContent"]

    sent = call("avibe", "send_message", {
        "project": "smoke", "recipient": "peer", "body": "Hello from Avibe", "key": "avibe-send",
    })
    inbox = call("peer", "inbox_list", {"project": "smoke"})
    assert any(message["id"] == sent["id"] for message in inbox["messages"])
    reply = call("peer", "reply", {"id": sent["id"], "body": "Hello back", "key": "peer-reply"})
    inbox = call("avibe", "inbox_list", {"project": "smoke"})
    assert any(message["id"] == reply["id"] and message["body"] == "Hello back" for message in inbox["messages"])
