#!/usr/bin/env python3
"""Tiny local stdio MCP server for E2E-RC12. Tools: e2e_ping plus e2e_toolN."""
import json
import os
import sys

COUNT = max(1, int(os.environ.get("MCP_TOOL_COUNT", "1") or "1"))


def tool(name):
    return {
        "name": name,
        "description": "Echo the input text back as pong (%s)." % name,
        "inputSchema": {
            "type": "object",
            "properties": {"text": {"type": "string"}},
            "required": ["text"],
        },
    }


TOOLS = [tool("ping")] + [tool("tool%d" % i) for i in range(2, COUNT + 1)]


def reply(obj):
    sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\n")
    sys.stdout.flush()


for line in sys.stdin:
    try:
        msg = json.loads(line)
    except Exception:
        continue
    method = msg.get("method")
    mid = msg.get("id")
    if method == "initialize":
        reply(
            {
                "jsonrpc": "2.0",
                "id": mid,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "e2e", "version": "1"},
                },
            }
        )
    elif method == "tools/list":
        reply({"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}})
    elif method == "tools/call":
        args = (msg.get("params") or {}).get("arguments") or {}
        reply(
            {
                "jsonrpc": "2.0",
                "id": mid,
                "result": {"content": [{"type": "text", "text": "pong:" + str(args.get("text", ""))}], "isError": False},
            }
        )
    elif method == "ping":
        reply({"jsonrpc": "2.0", "id": mid, "result": {}})
    elif mid is not None:
        reply({"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": "not found"}})
