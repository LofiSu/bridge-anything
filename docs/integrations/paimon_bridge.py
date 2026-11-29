"""Run a Paimon turn with an explicitly configured Bridge send tool."""

import asyncio
import json
import sys
from pathlib import Path
from typing import TypedDict

from paimon.agent import Agent
from paimon.events import TextDelta
from paimon.tools.base import Tool


class SendMessage(TypedDict):
    recipient: str
    body: str
    key: str


async def main() -> None:
    node, cli, config, principal, project = sys.argv[1:]
    prompt = sys.stdin.read()

    async def send(args, cwd, _mode, _context):
        payload = {**args, "project": project}
        process = await asyncio.create_subprocess_exec(
            node, cli, "call", config, principal, "send_message", "-",
            cwd=cwd,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            stdout, _ = await asyncio.wait_for(
                process.communicate(json.dumps(payload).encode()), timeout=15
            )
        finally:
            if process.returncode is None:
                process.kill()
                await process.wait()
        if process.returncode:
            return "Bridge could not send the message."
        return stdout.decode()

    tools = {
        "bridge_send_message": Tool(
            "Send a message to an authorized Bridge recipient. Reuse the key when retrying.",
            SendMessage,
            send,
        )
    }
    with Agent.open(cwd=Path.cwd(), mode="read", toolset=tools) as agent:
        async for event in agent.run_until_idle(prompt):
            if isinstance(event, TextDelta):
                print(event.text, end="", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
