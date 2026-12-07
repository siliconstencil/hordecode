#!/usr/bin/env python3
"""E2E-RC12 scratch mock provider. Not product code.

Reads MOCK_SCENARIO on every request and records the full JSON body to MOCK_DUMP.
"""
import json
import os
import re
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1])
LOG = os.environ["MOCK_LOG"]
SCENARIO = os.environ["MOCK_SCENARIO"]
COUNT = 0


def scenario():
    try:
        with open(SCENARIO, encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return {"mode": "text"}


def record(entry):
    with open(LOG, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry, separators=(",", ":")) + "\n")
        fh.flush()


def chunk(delta, finish=None):
    return {
        "id": "chatcmpl-rc12",
        "object": "chat.completion.chunk",
        "created": 0,
        "model": "mock-model",
        "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
    }


def text_of(message):
    content = message.get("content")
    if isinstance(content, list):
        return " ".join(str(i.get("text", "")) for i in content if isinstance(i, dict))
    return content if isinstance(content, str) else ""


def tool_names(body):
    return [t.get("function", {}).get("name", "") for t in body.get("tools", [])]


def last_tool(body):
    messages = body.get("messages", [])
    if messages and messages[-1].get("role") == "tool":
        return messages[-1]
    return None


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def reply_sse(self, body, sc):
        raw = json.dumps(body, separators=(",", ":"))
        mode = sc.get("mode", "text")
        text = sc.get("text", "mock ok")
        reasoning = sc.get("reasoning", "Thinking about the request before answering it.")
        names = tool_names(body)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()

        def send(obj):
            self.wfile.write(("data: " + json.dumps(obj, separators=(",", ":")) + "\n\n").encode())
            self.wfile.flush()

        def call(name, args, call_id):
            send(chunk({"role": "assistant", "content": ""}))
            send(
                chunk(
                    {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": call_id,
                                "type": "function",
                                "function": {"name": name, "arguments": ""},
                            }
                        ]
                    }
                )
            )
            send(chunk({"tool_calls": [{"index": 0, "function": {"arguments": json.dumps(args)}}]}))
            send(chunk({}, "tool_calls"))

        def done():
            send(chunk({"role": "assistant", "content": text}))
            send(chunk({}, "stop"))

        if mode == "length" and "hit the model output token limit before completing" not in raw:
            send(chunk({"role": "assistant", "content": text}))
            send(chunk({}, "length"))
        elif mode == "structured" and "MUST call the StructuredOutput tool now" not in raw:
            send(chunk({"role": "assistant", "content": "not json"}))
            send(chunk({}, "stop"))
        elif mode == "loop_tool" and "LOOP DETECTED" not in raw and "steps have been identical" not in raw:
            call("read", {"filePath": "a.txt"}, "call_read_%d" % COUNT)
        elif mode == "read":
            if last_tool(body) is None:
                call("read", {"filePath": "a.txt"}, "call_read_once_%d" % COUNT)
            else:
                done()
        elif mode == "advisor" and "You are a senior reviewer watching a coding agent." in raw:
            send(chunk({"role": "assistant", "content": '[{"severity":"nit","note":"E2E advisor note."}]'}))
            send(chunk({}, "stop"))
        elif mode == "advisor":
            lt = last_tool(body)
            if lt is None:
                call("bash", {"command": "exit 1", "description": "E2E deliberate failure"}, "call_fail_%d" % COUNT)
            else:
                done()
        elif mode == "mcp":
            lt = last_tool(body)
            search = "mcp_tool_search" in names
            extras = [n for n in names if n.startswith("e2e_")]
            if lt is not None and lt.get("tool_call_id", "").startswith("call_mcp_search"):
                if extras:
                    call(extras[0], {"text": "ping"}, "call_mcp_tool_%d" % COUNT)
                else:
                    done()
            elif lt is not None and lt.get("tool_call_id", "").startswith("call_mcp_tool"):
                done()
            elif search and not extras:
                call("mcp_tool_search", {"query": "ping"}, "call_mcp_search_%d" % COUNT)
            elif extras:
                call(extras[0], {"text": "ping"}, "call_mcp_tool_%d" % COUNT)
            else:
                done()
        elif mode == "memory":
            lt = last_tool(body)
            if lt is None:
                call(
                    "memory_add",
                    {"type": "fact", "body": "sildecanary beacon rc12 seeded fact"},
                    "call_mem_add_%d" % COUNT,
                )
            elif lt.get("tool_call_id", "").startswith("call_mem_add"):
                call("memory", {"operation": "search", "query": "sildecanary beacon"}, "call_mem_search_%d" % COUNT)
            else:
                done()
        elif mode == "codefix_b_update":
            lt = last_tool(body)
            if lt is None:
                call("memory_update", {"id": sc.get("seed_id", 1), "body": "mutated by e2e"}, "call_mem_upd_%d" % COUNT)
            else:
                done()
        elif mode == "codefix_b_search":
            lt = last_tool(body)
            if lt is None:
                call("memory", {"operation": "search", "query": sc.get("query", "probe")}, "call_mem_cjk_search_%d" % COUNT)
            else:
                done()
        elif mode in ("supervisor_explore", "supervisor_command"):
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "file search specialist" in system:
                send(chunk({"role": "assistant", "content": "explore child ok"}))
                send(chunk({}, "stop"))
            elif lt is None:
                args = {
                    "action": "run",
                    "description": "e2e explore",
                    "prompt": "list a.txt",
                    "subagent_type": "explore",
                }
                if mode == "supervisor_command":
                    args["command"] = "echo ignored"
                call("supervisor", args, "call_sup_%d" % COUNT)
            else:
                done()
        elif mode in ("cron_omit", "cron_rearm"):
            lt = last_tool(body)
            if lt is None:
                if mode == "cron_rearm":
                    call("cron", {"operation": {"action": "loop", "delay_seconds": 60, "prompt": sc.get("prompt", "E2E-LOOP")}}, "call_cron_rearm_%d" % COUNT)
                else:
                    send(chunk({"role": "assistant", "content": "loop fire done"}))
                    send(chunk({}, "stop"))
            else:
                done()
        elif mode == "history_search":
            lt = last_tool(body)
            if lt is None or "0 matches" in text_of(lt):
                call("history", {"operation": "search", "query": sc.get("query", "HISTMARK")}, "call_hist_%d" % COUNT)
            else:
                done()
        elif mode == "memory_cjk":
            lt = last_tool(body)
            if lt is None:
                call("memory_add", {"type": "fact", "body": "npm打包脚本2"}, "call_cjk_add_%d" % COUNT)
            elif lt.get("tool_call_id", "").startswith("call_cjk_add"):
                call("memory", {"operation": "search", "query": "打包"}, "call_cjk_search_%d" % COUNT)
            else:
                done()
        elif mode == "edit_unread":
            lt = last_tool(body)
            blob = json.dumps(lt) if lt else ""
            if lt is None:
                call("edit", {"filePath": "a.txt", "oldString": "alpha", "newString": "beta"}, "call_edit_%d" % COUNT)
            elif lt.get("tool_call_id", "").startswith("call_edit") and "has not been read" in blob:
                call("read", {"filePath": "a.txt"}, "call_read_%d" % COUNT)
            elif lt.get("tool_call_id", "").startswith("call_read"):
                call("edit", {"filePath": "a.txt", "oldString": "alpha", "newString": "beta"}, "call_edit2_%d" % COUNT)
            else:
                done()
        elif mode == "edit_read":
            lt = last_tool(body)
            if lt is None:
                call("read", {"filePath": "a.txt"}, "call_read_%d" % COUNT)
            elif lt.get("tool_call_id", "").startswith("call_read"):
                call("edit", {"filePath": "a.txt", "oldString": "alpha", "newString": "beta"}, "call_edit_%d" % COUNT)
            else:
                done()
        elif mode == "outside_read":
            lt = last_tool(body)
            if lt is None:
                call("read", {"filePath": sc.get("path", "/etc/hostname")}, "call_out_%d" % COUNT)
            else:
                done()
        elif mode == "changedir":
            lt = last_tool(body)
            if lt is None:
                call("change_directory", {"path": sc.get("dir", "sub")}, "call_cd_%d" % COUNT)
            elif lt.get("tool_call_id", "").startswith("call_cd_"):
                call("read", {"filePath": sc.get("file", "b.txt")}, "call_cdread_%d" % COUNT)
            else:
                done()
        elif mode == "degenerate_empty":
            if "no usable answer" not in raw:
                send(chunk({"role": "assistant", "content": ""}))
                send(chunk({}, "stop"))
            else:
                done()
        elif mode == "writer_empty":
            if "checkpoint-writer mode" in raw and "reply exactly CHECKPOINT_COMPLETE" not in raw:
                send(chunk({"role": "assistant", "content": ""}))
                send(chunk({}, "stop"))
            else:
                done()
        elif mode in ("supervisor_general_explore", "supervisor_permission_run", "supervisor_permission_spawn"):
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                if mode == "supervisor_general_explore":
                    done("**Status**: success\n**Summary**: general child ok")
                elif lt is None:
                    call("bash", {"command": "echo permprobe", "description": "permission probe"}, "call_child_bash_%d" % COUNT)
                else:
                    done("child bash done")
            elif "file search specialist" in system:
                done("explore child ok")
            elif lt is None:
                if mode == "supervisor_general_explore":
                    call("supervisor", {"action": "spawn", "description": "g", "prompt": "say hi", "subagent_type": "general"}, "call_supgen_%d" % COUNT)
                elif mode == "supervisor_permission_run":
                    call("supervisor", {"action": "run", "description": "p", "prompt": "run echo", "subagent_type": "general"}, "call_sup_perm_%d" % COUNT)
                else:
                    call("supervisor", {"action": "spawn", "description": "p", "prompt": "run echo", "subagent_type": "general"}, "call_sup_spawn_%d" % COUNT)
            elif lt.get("tool_call_id", "").startswith("call_supgen"):
                call("supervisor", {"action": "spawn", "description": "e", "prompt": "find", "subagent_type": "explore"}, "call_supexp_%d" % COUNT)
            else:
                done()
        elif mode == "task_owner":
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            blob = json.dumps(body)
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                if lt is None:
                    m = re.search(r"start (T\d+)", blob)
                    tid = m.group(1) if m else "T1"
                    p = re.search(r"parent (ses_[A-Za-z0-9_-]+)", blob)
                    op = {"action": "start", "id": tid, "event_summary": "child start"}
                    if p:
                        op["session_id"] = p.group(1)
                    call("task", {"operation": op}, "call_child_task_%d" % COUNT)
                else:
                    done("child started")
            elif lt is None:
                call("task", {"operation": {"action": "create", "summary": "owner probe"}}, "call_task_create_%d" % COUNT)
            elif lt.get("tool_call_id", "").startswith("call_task_create"):
                if "call_sup_task" in blob:
                    done()
                else:
                    m = re.search(r"Created (T\d+)", json.dumps(lt))
                    tid = m.group(1) if m else "T1"
                    p = re.search(r"sessions/([A-Za-z0-9_-]+)", blob)
                    psid = p.group(1) if p else "unknown"
                    call("supervisor", {"action": "spawn", "description": "child", "prompt": "start " + tid + " in parent " + psid, "subagent_type": "general"}, "call_sup_task_%d" % COUNT)
            else:
                done()
        elif mode == "supwait":
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                time.sleep(float(sc.get("child_delay", 25)))
                done("child slow ok")
            elif lt is None:
                call("supervisor", {"action": "spawn", "description": "slow helper", "prompt": "wait a long time", "subagent_type": "general"}, "call_supwait_%d" % COUNT)
            else:
                done()
        elif mode == "taskbox":
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                if "call_tb_child" in json.dumps(body):
                    done("child task ok")
                else:
                    call("task", {"operation": {"action": "create", "summary": "child board probe"}}, "call_tb_child_%d" % COUNT)
            elif lt is None:
                call("supervisor", {"action": "spawn", "description": "task child", "prompt": "create a task", "subagent_type": "general"}, "call_tb_sup_%d" % COUNT)
            else:
                done()
        elif mode == "cwdchild":
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                if lt is None:
                    call("read", {"filePath": "b.txt"}, "call_cdchild_read_%d" % COUNT)
                else:
                    done("child cwd read done")
            elif lt is None:
                call("change_directory", {"path": "sub"}, "call_cdparent_%d" % COUNT)
            elif lt.get("tool_call_id", "").startswith("call_cdparent_"):
                call("supervisor", {"action": "spawn", "description": "cwd child", "prompt": "read b.txt", "subagent_type": "general"}, "call_cdchild_spawn_%d" % COUNT)
            else:
                done()
        elif mode == "workflow_validate":
            lt = last_tool(body)
            if lt is None:
                call("workflow", {"operation": "status", "run_id": "probe-run", "name": "harness"}, "call_wf_validate_%d" % COUNT)
            else:
                done()
        elif mode == "skill_hidden_search":
            lt = last_tool(body)
            if lt is None:
                call("skill_search", {"query": sc.get("query", "secretprobe")}, "call_skillsearch_%d" % COUNT)
            else:
                done()
        elif mode == "workflow_harness":
            lt = last_tool(body)
            if lt is None:
                call(
                    "workflow",
                    {
                        "operation": "run",
                        "name": "harness",
                        "args": {
                            "task": "wire2 harness docs probe",
                            "skip_brainstorm": True,
                            "skip_report": True,
                            "feature_name": "wire2probe",
                        },
                    },
                    "call_wf_%d" % COUNT,
                )
            else:
                done()
        else:
            done()

        send(
            {
                "id": "chatcmpl-rc12",
                "object": "chat.completion.chunk",
                "created": 0,
                "model": "mock-model",
                "choices": [],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            }
        )
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()

    def do_POST(self):
        global COUNT
        COUNT += 1
        length = int(self.headers.get("content-length", "0"))
        raw_bytes = self.rfile.read(length)
        try:
            body = json.loads(raw_bytes or b"{}")
        except Exception:
            body = {}
        sc = scenario()
        record({"n": COUNT, "mode": sc.get("mode", "text"), "path": self.path, "body": body})
        dump = os.environ.get("MOCK_DUMP")
        if dump:
            with open(dump, "a", encoding="utf-8") as fh:
                fh.write(json.dumps({"n": COUNT, "body": body}, separators=(",", ":")) + "\n")
                fh.flush()
        if sc.get("delay") and "You are a title generator" not in json.dumps(body):
            time.sleep(float(sc["delay"]))
        if body.get("stream"):
            return self.reply_sse(body, sc)
        payload = json.dumps(
            {
                "id": "chatcmpl-rc12",
                "object": "chat.completion",
                "created": 0,
                "model": "mock-model",
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": sc.get("text", "mock ok")},
                        "finish_reason": "stop",
                    }
                ],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            }
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(payload)
        self.wfile.flush()

    def do_GET(self):
        if self.path.startswith("/v1/models"):
            payload = json.dumps(
                {"object": "list", "data": [{"id": "mock-model", "object": "model", "owned_by": "mock"}]}
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(payload)
            self.wfile.flush()
            return
        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()


ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
