import os
import unittest
import tempfile
import subprocess
import sys
from pathlib import Path
from cryptography.exceptions import InvalidTag
from .protocol import decode, encode, seal, unseal


class Tests(unittest.TestCase):
    def test_roundtrip(self):
        key = os.urandom(32)
        for n in range(256):
            x = dict(prompt="テスト", references=[os.urandom(n)], seed=2**63-1)
            frame = seal(key, 1, encode(x))
            self.assertEqual(decode(unseal(key, frame, 1)), x)
            i = n % len(frame)
            with self.assertRaises((ValueError, InvalidTag)):
                unseal(key, frame[:i]+bytes([frame[i]^1])+frame[i+1:])
        with self.assertRaises(InvalidTag):
            unseal(os.urandom(32), frame)
        for i in range(len(frame)):
            with self.assertRaises(ValueError):
                unseal(key, frame[:i])

    def test_bad_cbor(self):
        for x in ("", "a2616101616102", "ff", "0000", "81"*10+"00", "5affffffff"):
            with self.assertRaises(ValueError):
                decode(bytes.fromhex(x))

    def test_stream(self):
        with tempfile.TemporaryDirectory() as d:
            key = str(Path(d)/"key")
            cli = [sys.executable, "-m", "secure_io"]
            subprocess.run(cli+["keygen","-o",key],check=True)
            def run(action, data, code):
                result = subprocess.run(cli+[action,"--key",key,"--seen-dir",d],
                    input=data, capture_output=True, env=dict(os.environ, ANIMA_HOME=d))
                self.assertEqual(result.returncode,code)
                return result.stdout
            req = run("pack",b'{"prompt":"test"}',0)
            self.assertFalse(run("run",req[:-1],2))
            res = run("run",req,3)
            self.assertEqual(decode(run("decrypt",res,0))["status"],"error")
            self.assertFalse(run("run",req,2))
