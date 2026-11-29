"""Exercise Kiro Crew's native gateway backend against Bridge stdio."""
import asyncio
import json
import os
import sys
import tempfile
from contextlib import AsyncExitStack
from pathlib import Path

from kiro_crew.mcp_gateway.app_call import _roundtrip
from kiro_crew.mcp_gateway.backend import spawn_backend
from kiro_crew.mcp_gateway.pool import PoolKey


async def verify(node, cli, path):
    config = path / "bridge.json"
    config.write_text(json.dumps({
        "database": str(path / "bridge.sqlite"),
        "grants": {"kiro-crew": ["smoke"], "peer": ["smoke"]},
    }))
    config.chmod(0o600)
    async with AsyncExitStack() as stack:
        async def connect(principal):
            backend = await spawn_backend(
                PoolKey(principal, "fixture-command", "fixture-env", str(path), "1", os.getuid()),
                node, [cli, "mcp", str(config), principal], {"HOME": str(path)}, str(path),
            )
            stack.push_async_callback(backend.shutdown)
            backend._stdout_task = asyncio.create_task(backend.run_stdout_pump())
            await backend.prime_initialize({
                "jsonrpc": "2.0", "id": 0, "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26", "capabilities": {},
                    "clientInfo": {"name": "bridge-crew-acceptance", "version": "1"},
                },
            }, timeout=10)
            tools = await request(backend, "tools/list", {})
            assert {"send_message", "reply", "inbox_list"} <= {tool["name"] for tool in tools["tools"]}
            return backend

        async def request(backend, method, params):
            response = await _roundtrip(backend, {
                "jsonrpc": "2.0", "id": 1, "method": method, "params": params,
            }, caller=None, timeout=10)
            assert "error" not in response, response
            return response["result"]

        async def call(backend, name, arguments):
            result = await request(backend, "tools/call", {"name": name, "arguments": arguments})
            assert not result.get("isError"), result
            return result["structuredContent"]

        crew, peer = await connect("kiro-crew"), await connect("peer")
        sent = await call(crew, "send_message", {
            "project": "smoke", "recipient": "peer", "body": "From Crew", "key": "crew-send",
        })
        inbox = await call(peer, "inbox_list", {"project": "smoke"})
        assert any(message["id"] == sent["id"] and message["sender"] == "kiro-crew" for message in inbox["messages"])
        reply = await call(peer, "reply", {"id": sent["id"], "body": "To Crew", "key": "peer-reply"})
        inbox = await call(crew, "inbox_list", {"project": "smoke"})
        assert any(message["id"] == reply["id"] and message["conversation"] == sent["conversation"]
                   for message in inbox["messages"])
        print("PASS Kiro Crew native MCP gateway backend sent and read the correlated reply")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="bridge-crew-mcp-") as directory:
        os.environ["KIROCREW_HOME"] = str(Path(directory) / "crew")
        asyncio.run(verify(*sys.argv[1:], Path(directory)))
