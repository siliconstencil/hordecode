#!/usr/bin/env python3
"""Tiny local stdio MCP server for E2E-RC12. One tool: e2e_ping."""
import json
import sys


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
        reply(
            {
                "jsonrpc": "2.0",
                "id": mid,
                "result": {
                    "tools": [
                        {
                            "name": "ping",
                            "description": "Echo the input text back as pong.",
                            "inputSchema": {
                                "type": "object",
                                "properties": {"text": {"type": "string"}},
                                "required": ["text"],
                            },
                        }
                    ]
                },
            }
        )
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
