#!/usr/bin/env python3
"""Fail-closed startup tests for the wire2 harness. Not product code."""
import os
import socket
import sys
import threading
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

if not os.environ.get("TMPDIR") and not os.environ.get("WIRE2_ROOT"):
    sys.exit("set TMPDIR (project scratch) before running test_wire2lib.py")

import wire2lib


def free_port():
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]
    finally:
        s.close()


class MockStartupFailure(unittest.TestCase):
    def test_busy_port_raises_port_busy(self):
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", 0))
        listener.listen(8)
        listener.settimeout(0.2)
        port = listener.getsockname()[1]
        stop = threading.Event()

        def accept_loop():
            while not stop.is_set():
                try:
                    conn, _ = listener.accept()
                    conn.close()
                except socket.timeout:
                    continue
                except OSError:
                    return

        thread = threading.Thread(target=accept_loop, daemon=True)
        thread.start()
        try:
            with self.assertRaises(RuntimeError) as caught:
                wire2lib.Mock("busytest", port, "text")
        finally:
            stop.set()
            thread.join(timeout=2)
            listener.close()
        self.assertEqual(getattr(caught.exception, "cause", None), "harness_port_busy")
        self.assertIn(str(port), str(caught.exception))

    def test_mock_that_exits_before_binding_raises_mock_failed(self):
        port = free_port()
        os.makedirs(wire2lib.ROOT, exist_ok=True)
        script = os.path.join(wire2lib.ROOT, "exit_mock.py")
        with open(script, "w", encoding="utf-8") as fh:
            fh.write("import sys\nsys.exit(7)\n")
        original = wire2lib.MOCK
        wire2lib.MOCK = script
        try:
            with self.assertRaises(RuntimeError) as caught:
                wire2lib.Mock("exittest", port, "text")
        finally:
            wire2lib.MOCK = original
        self.assertEqual(getattr(caught.exception, "cause", None), "harness_mock_failed")
        self.assertIn(str(port), str(caught.exception))
        self.assertIn("7", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
