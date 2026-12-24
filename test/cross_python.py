"""Kiểm tra chéo với bản Python gốc.  verify <dir> | prove <dir>"""
import pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent / "reference"))
import zkcp_poseidon_demo as z

mode, folder = sys.argv[1], pathlib.Path(sys.argv[2])
read = lambda name: (folder / name).read_bytes()
BITS = (z.N_AND + 7) // 8


def load(pi, n_bytes):
    n, n_mul, at = z.n_chunks(n_bytes), z.count_muls(n_bytes), 8
    def take(size):
        nonlocal at
        at += size
        return pi[at - size:at]
    ints = lambda count: [int.from_bytes(take(32), "big") for _ in range(count)]
    commits, hs, fs, opened = [], [], [], []
    for _ in range(z.ROUNDS):
        commits.append([take(32) for _ in range(3)])
        hs.append(ints(3))
        fs.append([ints(n + 1) for _ in range(3)])
        sa, sb = take(16), take(16)
        ka, kb = ints(2)
        opened.append((sa, sb, ka, kb, ints(n), ints(n), int.from_bytes(take(BITS), "big"), ints(n_mul)))
    assert at == len(pi)
    return commits, hs, fs, opened


def dump(pi):
    out = [b"ZKCPPI01"]
    for commits, hs, fs, (sa, sb, ka, kb, ma, mb, bits, view) in zip(*pi):
        out += [*commits, z.pack(hs), *map(z.pack, fs), sa, sb, z.pack([ka, kb]), z.pack(ma), z.pack(mb),
                bits.to_bytes(BITS, "big"), z.pack(view)]
    return b"".join(out)


if mode == "verify":
    m, k, d, h, c = map(read, ("m", "k", "d", "h", "c"))
    assert z.file_hash(m) == d and z.encrypt(k, m) == c and z.sha256(k) == h and z.decrypt(k, c) == m
    assert z.verify(d, h, c, load(read("pi"), len(m))) is True
else:
    m, k = read("m"), read("k")
    d, h, c = z.file_hash(m), z.sha256(k), z.encrypt(k, m)
    (folder / "pi_py").write_bytes(dump(z.prove(m, k, d, h, c)))
print(mode, "OK")
