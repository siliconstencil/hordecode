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
        "id": "chatcmpl-mock",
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


def latest_turn_text(body):
    """User text in the latest turn: user messages after the last assistant message.

    A follow-up prompt sent right after a spawn can share the turn with the child's
    supervisor-notification, which arrives as an extra user message. Matching only
    the last user message misses the prompt in that case.
    """
    messages = body.get("messages", [])
    start = 0
    for index, message in enumerate(messages):
        if message.get("role") == "assistant":
            start = index + 1
    return "\n".join(text_of(m) for m in messages[start:] if m.get("role") == "user")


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

        def done(message=None):
            send(chunk({"role": "assistant", "content": text if message is None else message}))
            send(chunk({}, "stop"))

        title = "You are a title generator" in raw
        if mode == "shellexit" and not title:
            lt = last_tool(body)
            if lt is None:
                call("bash", {"command": "sh -c 'echo out; exit 3'", "description": "shelexit probe"}, "call_shellexit_%d" % COUNT)
            else:
                done()
        elif mode == "subfork1" and not title:
            lt = last_tool(body)
            last_user = ""
            for m in body.get("messages", []):
                if m.get("role") == "user":
                    last_user = text_of(m)
            if "SUBFORK1-CHILD" in last_user:
                done("child ok")
            elif lt is not None:
                done("parent done")
            elif "SUBFORK1-PARENT" in last_user:
                call("supervisor", {"action": "spawn", "description": "fork probe child", "prompt": "SUBFORK1-CHILD task reply", "context": sc.get("ctx", "none"), "subagent_type": "general"}, "call_subfork1_%d" % COUNT)
            else:
                done("mock ok")
        elif mode == "wfstatus" and not title:
            lt = last_tool(body)
            if lt is None:
                call("workflow", {"operation": "run", "script": sc.get("script", "")}, "call_wfstatus_run_%d" % COUNT)
            elif lt.get("tool_call_id", "").startswith("call_wfstatus_run"):
                m = re.search(r"run_id: (\S+)", text_of(lt))
                if m:
                    call("workflow", {"operation": "status", "run_id": m.group(1)}, "call_wfstatus_status_%d" % COUNT)
                else:
                    done()
            else:
                done()
        elif mode == "d7cost" and not title:
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                done("child cost ok")
            elif lt is None:
                call("supervisor", {"action": "spawn", "description": "cost child", "prompt": "say hi", "subagent_type": "general"}, "call_d7_sup_%d" % COUNT)
            else:
                done()
        elif mode == "notify_noheader" and not title:
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                done("child finished without a status header")
            elif "call_notify_spawn" in json.dumps(body):
                done()
            elif lt is None:
                call("supervisor", {"action": "spawn", "description": "notify child", "prompt": "finish quietly", "subagent_type": "general"}, "call_notify_spawn_%d" % COUNT)
            else:
                done()
        elif mode == "mem_add" and not title:
            lt = last_tool(body)
            if lt is None:
                call("memory_add", {"type": "fact", "body": sc.get("marker", "MEM181-MARKER"), "scope": "sessions"}, "call_memadd_%d" % COUNT)
            else:
                done()
        elif mode == "mem_search" and not title:
            lt = last_tool(body)
            if lt is None:
                args = {"operation": "search", "query": sc.get("query", "MEM181-MARKER")}
                if sc.get("scope"):
                    args["scope"] = sc["scope"]
                if sc.get("scope_id"):
                    args["scope_id"] = sc["scope_id"]
                call("memory", args, "call_memsearch_%d" % COUNT)
            else:
                done()
        elif mode == "mem_episode" and not title:
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                if lt is None:
                    call("memory_session", {"summary": sc.get("marker", "MEM181-EPISODE")}, "call_memep_child_%d" % COUNT)
                else:
                    done("child episode ok")
            elif "call_memep_sup" in json.dumps(body):
                done()
            elif lt is None:
                call("supervisor", {"action": "spawn", "description": "episode child", "prompt": "record the episode", "subagent_type": "general"}, "call_memep_sup_%d" % COUNT)
            else:
                done()
        elif mode == "mem_forget_child" and not title:
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                if lt is None:
                    call("memory_forget", {"id": int(sc.get("seed_id", 1)), "dry_run": True}, "call_memforget_%d" % COUNT)
                else:
                    done("child forget ok")
            elif "call_memforget_sup" in json.dumps(body):
                done()
            elif lt is None:
                call("supervisor", {"action": "run", "description": "forget child", "prompt": "forget the record", "subagent_type": "general"}, "call_memforget_sup_%d" % COUNT)
            else:
                done()
        elif mode == "acp_perm" and not title:
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                if lt is None:
                    call("bash", {"command": "echo permprobe", "description": "acp permission probe"}, "call_acp_child_bash_%d" % COUNT)
                else:
                    done("acp child bash done")
            elif lt is None:
                call("supervisor", {"action": "run", "description": "acp child", "prompt": "run echo", "subagent_type": "general"}, "call_acp_sup_%d" % COUNT)
            else:
                done()
        elif mode == "acp_part" and not title:
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                if lt is None:
                    call("bash", {"command": "echo partprobe", "description": "acp part probe"}, "call_acp_part_child_bash_%d" % COUNT)
                else:
                    done("PARTEVT child said hi")
            elif lt is None:
                call("supervisor", {"action": "run", "description": "acp part child", "prompt": "run echo", "subagent_type": "general"}, "call_acp_part_sup_%d" % COUNT)
            else:
                done("parent done")
        elif mode == "length" and "hit the model output token limit before completing" not in raw:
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
        elif mode == "mcptree":
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                done("mcptree child tools=%d" % len(names))
            elif "mcp_tool_search" in names and "call_mcptree_search" not in raw:
                call("mcp_tool_search", {"query": "ping"}, "call_mcptree_search_%d" % COUNT)
            elif lt is not None and lt.get("tool_call_id", "").startswith("call_mcptree_search"):
                call("supervisor", {"action": "spawn", "description": "mcp child", "prompt": "report your tools", "subagent_type": "general"}, "call_mcptree_spawn_%d" % COUNT)
            elif "call_mcptree_spawn" not in raw:
                call("supervisor", {"action": "spawn", "description": "mcp child", "prompt": "report your tools", "subagent_type": "general"}, "call_mcptree_spawn_%d" % COUNT)
            else:
                done()
        elif mode == "d5revert":
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                if lt is None:
                    call("read", {"filePath": "a.txt"}, "call_d5_child_read_%d" % COUNT)
                elif lt.get("tool_call_id", "").startswith("call_d5_child_read"):
                    call("edit", {"filePath": "a.txt", "oldString": "alpha", "newString": "beta"}, "call_d5_child_edit_%d" % COUNT)
                else:
                    done("child edited a.txt")
            elif lt is None and "call_d5_spawn" not in json.dumps(body):
                call("supervisor", {"action": "spawn", "description": "edit child", "prompt": "edit a.txt", "subagent_type": "general"}, "call_d5_spawn_%d" % COUNT)
            else:
                done()
        elif mode == "d5late":
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                if lt is None:
                    call("bash", {"command": "sleep 3; sed -i s/alpha/beta/ a.txt"}, "call_d5late_child_bash_%d" % COUNT)
                else:
                    done("late child edited a.txt")
            elif "call_d5late_spawn" not in json.dumps(body):
                call("supervisor", {"action": "spawn", "description": "late child", "prompt": "edit a.txt late", "subagent_type": "general"}, "call_d5late_spawn_%d" % COUNT)
            elif lt is not None and lt.get("tool_call_id", "").startswith("call_d5late_spawn"):
                time.sleep(1.2)
                done()
            else:
                done()
        elif mode == "d5race":
            # Forced late write: the child's bash edits a.txt first and
            # then holds the same tool/message open. The file is beta while the
            # child turn is still running and its patch part does not exist yet.
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                if lt is None:
                    call("bash", {"command": "sed -i s/alpha/beta/ a.txt; sleep %d" % scenario().get("child_hold_s", 25)}, "call_d5race_child_bash_%d" % COUNT)
                else:
                    done("late child edited a.txt")
            elif "call_d5race_spawn" not in json.dumps(body):
                call("supervisor", {"action": "spawn", "description": "late child", "prompt": "edit a.txt late", "subagent_type": "general"}, "call_d5race_spawn_%d" % COUNT)
            else:
                done()
        elif mode in ("d6fork", "d8move"):
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                done("child done")
            elif lt is None and "call_fk_spawn" not in json.dumps(body):
                call("supervisor", {"action": "spawn", "description": "fork child", "prompt": "child work", "subagent_type": "general"}, "call_fk_spawn_%d" % COUNT)
            else:
                done()
        elif mode == "u6read":
            # H5 contract: read, then ask for context "full". The tool schema
            # rejects the value, so no child ever starts; finish normally after
            # the rejection instead of waiting for a child edit.
            lt = last_tool(body)
            if lt is None and "call_u6_parent_read" not in json.dumps(body):
                call("read", {"filePath": "a.txt"}, "call_u6_parent_read_%d" % COUNT)
            elif lt.get("tool_call_id", "").startswith("call_u6_parent_read"):
                call("supervisor", {"action": "spawn", "description": "full context child", "prompt": "edit a.txt", "subagent_type": "general", "context": "full"}, "call_u6_spawn_%d" % COUNT)
            else:
                done("context full rejected; parent turn done")
        elif mode == "u1peer":
            lt = last_tool(body)
            if "U1-CHILD-MARK" in raw and lt is None:
                done("peer child ok")
            elif "call_u1_create" in raw:
                done()
            elif lt is None and "call_u1_create" not in raw:
                call("session", {"operation": {"action": "create", "task": "U1-CHILD-MARK report", "title": "u1 peer"}}, "call_u1_create_%d" % COUNT)
            else:
                done()
        elif mode == "latchtree":
            lt = last_tool(body)
            users = [m for m in body.get("messages", []) if m.get("role") == "user"]
            last_user = text_of(users[-1]) if users else ""
            if lt is not None:
                if lt.get("tool_call_id", "").startswith("call_l3_mid_spawn"):
                    time.sleep(float(sc.get("mid_delay", 60)))
                    done("mid slow %d" % COUNT)
                else:
                    done("tool turn %d" % COUNT)
            elif "WAKE-MIDSUP" in last_user:
                m = re.search(r"supervisor (general-[0-9]+)", last_user)
                if m:
                    call("supervisor", {"operation": {"action": "send", "to_supervisor_id": m.group(1), "content": "LATCH3-WAKE explicit parent message"}}, "call_l3_wake_mid_%d" % COUNT)
                else:
                    done("no mid supervisor id %d" % COUNT)
            elif "WAKE-GRANDSUP" in last_user:
                m = re.search(r"supervisor (general-[0-9]+)", last_user)
                if m:
                    call("supervisor", {"operation": {"action": "send", "to_supervisor_id": m.group(1), "content": "LATCH3-GRAND2 report to parent"}}, "call_l3_wake_grand_%d" % COUNT)
                else:
                    done("no grand supervisor id %d" % COUNT)
            elif "LATCH3-MID" in last_user:
                call("supervisor", {"operation": {"action": "spawn", "description": "grand child", "prompt": "LATCH3-GRAND report", "subagent_type": "general"}}, "call_l3_mid_spawn_%d" % COUNT)
            elif "LATCH3-ROOT" in last_user:
                call("supervisor", {"operation": {"action": "spawn", "description": "mid child", "prompt": "LATCH3-MID spawn a grandchild then sleep", "subagent_type": "general"}}, "call_l3_root_spawn_%d" % COUNT)
            elif "LATCH3-WAKE" in last_user:
                done("mid woke on explicit parent message %d" % COUNT)
            elif "LATCH3-GRAND2" in last_user:
                done("grand second %d" % COUNT)
            elif "LATCH3-GRAND" in last_user:
                done("grand first %d" % COUNT)
            elif "<supervisor-notification>" in last_user:
                done("notification noted %d" % COUNT)
            else:
                done()
        elif mode == "memory":
            lt = last_tool(body)
            if lt is None:
                call(
                    "memory_add",
                    {"type": "fact", "body": "sildecanary beacon wire seeded fact"},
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
        elif mode == "edit_hint":
            lt = last_tool(body)
            if lt is None:
                call("read", {"filePath": "a.txt"}, "call_hint_read_%d" % COUNT)
            elif lt.get("tool_call_id", "").startswith("call_hint_read"):
                call(
                    "edit",
                    {"filePath": "a.txt", "oldString": "beta line\ngamma lines", "newString": "beta line\ngamma row"},
                    "call_hint_edit_%d" % COUNT,
                )
            else:
                done()
        elif mode == "edit_utf8":
            lt = last_tool(body)
            if lt is None:
                call("read", {"filePath": "bad.txt"}, "call_utf8_read_%d" % COUNT)
            elif lt.get("tool_call_id", "").startswith("call_utf8_read"):
                call(
                    "edit",
                    {"filePath": "bad.txt", "oldString": "abc", "newString": "xyz"},
                    "call_utf8_edit_%d" % COUNT,
                )
            else:
                done()
        elif mode == "shell_truncate":
            lt = last_tool(body)
            if lt is None:
                call(
                    "bash",
                    {
                        "command": "i=1; while [ $i -le 20000 ]; do echo line-$i; i=$((i+1)); done; exit 7",
                        "description": "quickwin truncation probe",
                    },
                    "call_trunc_run_%d" % COUNT,
                )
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
        elif mode in ("no_finish", "no_finish_hang"):
            # Hordecode: SSE e1 -- end the stream with no finish frame. A hang
            # holds the connection so a probe can abort it.
            send(chunk({"role": "assistant", "content": ""}))
            if mode == "no_finish_hang":
                time.sleep(120)
                return
            if "no usable answer" in raw:
                done("final answer after one retry")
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
            elif mode != "supervisor_general_explore" and "call_sup_" in json.dumps(body):
                # one delegation per probe; a completion notification must not spawn again
                done()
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
        elif mode == "w1_peer" and not title:
            lt = last_tool(body)
            raw_body = json.dumps(body)
            users = [m for m in body.get("messages", []) if m.get("role") == "user"]
            last_user = text_of(users[-1]) if users else ""
            user_text = "\n".join(text_of(m) for m in users)
            if "W1-PEER-TASK1" in last_user:
                done("W1-PEER-ANSWER1")
            elif "W1-PEER-TASK2" in last_user:
                done("W1-PEER-ANSWER2")
            elif "W1-PARENT-SEND2" in user_text and "call_w1_send" not in raw_body:
                # the send prompt can share a turn with the peer's turn-1
                # notification or a tool result; the parent marker wins over the
                # tool-result short-circuit so a send is never dropped.
                m = re.search(r"W1-PARENT-SEND2 (ses_[A-Za-z0-9_-]+)", user_text)
                if m:
                    call("session", {"operation": {"action": "send", "sessionID": m.group(1), "task": "W1-PEER-TASK2 reply with answer2"}}, "call_w1_send_%d" % COUNT)
                else:
                    done("w1 no peer id")
            elif lt is not None:
                done("w1 tool result done")
            elif "W1-PARENT-MARK" in last_user:
                call("session", {"operation": {"action": "create", "task": "W1-PEER-TASK1 reply with answer1", "title": "w1 peer"}}, "call_w1_create_%d" % COUNT)
            else:
                done()
        elif mode == "w2_resume" and not title:
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            raw_body = json.dumps(body)
            users = [m for m in body.get("messages", []) if m.get("role") == "user"]
            last_user = text_of(users[-1]) if users else ""
            user_text = "\n".join(text_of(m) for m in users)
            turn = latest_turn_text(body)
            if "full-capability general-purpose subagent" in system:
                if "W2-CHILD-RESUME" in last_user:
                    done("W2-CHILD-ANSWER2")
                elif "W2-CHILD-SLOW" in last_user and lt is None:
                    call("bash", {"command": "sleep 120", "description": "w2 slow"}, "call_w2_slow_%d" % COUNT)
                elif lt is not None:
                    done("W2-CHILD-TOOL-DONE")
                else:
                    done("W2-CHILD-OTHER")
            elif "W2-PARENT-SEND" in user_text and "call_w2_send" not in raw_body:
                # the resume prompt can share a turn with a tool result; the
                # parent marker wins over the tool-result short-circuit so the
                # send is never dropped.
                m = re.search(r"W2-PARENT-SEND (general-[0-9]+)", user_text)
                if m:
                    call("supervisor", {"operation": {"action": "send", "to_supervisor_id": m.group(1), "content": "W2-CHILD-RESUME reply with answer2"}}, "call_w2_send_%d" % COUNT)
                else:
                    done("w2 no child id")
            elif "W2-PARENT-CANCEL" in user_text and "call_w2_cancel" not in raw_body:
                m = re.search(r"W2-PARENT-CANCEL (general-[0-9]+)", user_text)
                if m:
                    call("supervisor", {"operation": {"action": "cancel", "supervisor_id": m.group(1)}}, "call_w2_cancel_%d" % COUNT)
                else:
                    done("w2 no cancel id")
            elif lt is not None:
                done("W2-PARENT-TOOL-DONE")
            elif "W2-PARENT-MARK" in turn:
                call("supervisor", {"operation": {"action": "spawn", "description": "slow child", "prompt": "W2-CHILD-SLOW block in a slow bash", "subagent_type": "general"}}, "call_w2_spawn_%d" % COUNT)
            else:
                done()
        elif mode == "sys2" and not title:
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            raw_body = json.dumps(body)
            user_text = "\n".join(text_of(m) for m in body.get("messages", []) if m.get("role") == "user")
            if "full-capability general-purpose subagent" in system:
                done("SYS2-CHILD-ANSWER")
            elif "SYS2-PARENT-CANCEL" in user_text and "call_sys2_cancel" not in raw_body:
                m = re.search(r"SYS2-PARENT-CANCEL\s+(general-[0-9]+)", user_text)
                if m:
                    call("supervisor", {"operation": {"action": "cancel", "supervisor_id": m.group(1)}}, "call_sys2_cancel_%d" % COUNT)
                else:
                    done("sys2 no cancel id")
            elif "SYS2-PARENT-WAIT" in user_text and "call_sys2_wait" not in raw_body:
                m = re.search(r"SYS2-PARENT-WAIT\s+(general-[0-9]+)", user_text)
                if m:
                    call("supervisor", {"operation": {"action": "wait", "supervisor_id": m.group(1)}}, "call_sys2_wait_%d" % COUNT)
                else:
                    done("sys2 no wait id")
            elif "SYS2-PARENT-SEND" in user_text and "call_sys2_send" not in raw_body:
                m = re.search(r"SYS2-PARENT-SEND\s+(ses_[A-Za-z0-9_-]+)", user_text)
                if m:
                    call("session", {"operation": {"action": "send", "sessionID": m.group(1), "task": "SYS2-CHILD-AGAIN"}}, "call_sys2_send_%d" % COUNT)
                else:
                    done("sys2 no child session id")
            elif "SYS2-PARENT-SPAWN" in user_text and "call_sys2_spawn" not in raw_body:
                call("supervisor", {"operation": {"action": "spawn", "description": "sys2 child", "prompt": "SYS2-CHILD answer", "subagent_type": "general"}}, "call_sys2_spawn_%d" % COUNT)
            elif lt is not None:
                done("SYS2-PARENT-TOOL-DONE")
            else:
                done()
        elif mode == "supargs" and not title:
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            users = [m for m in body.get("messages", []) if m.get("role") == "user"]
            last_user = text_of(users[-1]) if users else ""
            if "full-capability general-purpose subagent" in system:
                done("SUPARGS-CHILD-OK")
            elif lt is not None:
                done("SUPARGS-PARENT-TOOL-DONE")
            elif "SUPARGS-STRING-TIMEOUT" in last_user:
                call(
                    "supervisor",
                    {
                        "operation": {
                            "action": "run",
                            "description": "supargs string timeout",
                            "prompt": "SUPARGS-CHILD-OK say hi",
                            "subagent_type": "general",
                            "timeout_ms": "600000",
                        }
                    },
                    "call_supargs_timeout_%d" % COUNT,
                )
            elif "SUPARGS-DEFAULT-AGENT" in last_user:
                call(
                    "supervisor",
                    {"operation": {"action": "spawn", "description": "supargs default agent", "prompt": "SUPARGS-CHILD-OK say hi"}},
                    "call_supargs_default_%d" % COUNT,
                )
            else:
                done()
        elif mode == "spend_steps" and not title:
            tools_done = len([m for m in body.get("messages", []) if m.get("role") == "tool"])
            if tools_done < int(sc.get("tools", 2)):
                call("glob", {"pattern": "*.txt"}, "call_spend_glob_%d_%d" % (COUNT, tools_done))
            else:
                done(sc.get("done_text", "spend steps done"))
        elif mode == "spend_spawn" and not title:
            system = "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")
            lt = last_tool(body)
            if "full-capability general-purpose subagent" in system:
                if lt is None:
                    call("glob", {"pattern": "*.txt"}, "call_spend_child_glob_%d" % COUNT)
                else:
                    done("spend child done")
            elif lt is None:
                call(
                    "supervisor",
                    {"operation": {"action": "spawn", "description": "spend child", "prompt": "SPEND-CHILD work", "subagent_type": "general"}},
                    "call_spend_spawn_%d" % COUNT,
                )
            else:
                done("spend parent done")
        else:
            done()

        send(
            {
                "id": "chatcmpl-mock",
                "object": "chat.completion.chunk",
                "created": 0,
                "model": "mock-model",
                "choices": [],
                "usage": sc.get("usage", {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}),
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
        record({"n": COUNT, "t": time.time(), "mode": sc.get("mode", "text"), "path": self.path, "body": body})
        dump = os.environ.get("MOCK_DUMP")
        if dump:
            with open(dump, "a", encoding="utf-8") as fh:
                fh.write(json.dumps({"n": COUNT, "body": body}, separators=(",", ":")) + "\n")
                fh.flush()
        if sc.get("http_status") and "You are a title generator" not in json.dumps(body):
            # Hordecode: SSE e2/e3 -- return a chosen HTTP error instead of a stream.
            payload = json.dumps(
                sc.get("http_body") or {"error": {"message": "mock error", "type": "invalid_request_error"}}
            ).encode()
            self.send_response(int(sc["http_status"]))
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(payload)
            self.wfile.flush()
            return
        if sc.get("delay") and "You are a title generator" not in json.dumps(body):
            time.sleep(float(sc["delay"]))
        if body.get("stream"):
            return self.reply_sse(body, sc)
        payload = json.dumps(
            {
                "id": "chatcmpl-mock",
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
                "usage": sc.get("usage", {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}),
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
