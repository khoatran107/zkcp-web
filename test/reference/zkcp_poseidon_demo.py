"""Demo ZKCP dùng Poseidon, chỉ dùng thư viện chuẩn của Python.

Alice chứng minh:  tồn tại (m, k):  c = Enc_k(m)  ∧  SHA256(k) = h  ∧  Poseidon(m) = d
Công khai: c, h, d.   Bí mật: m, k.

- Băm file và mã hóa: Poseidon (tính trên số nguyên mod P).
- Băm khóa: vẫn là SHA256 (tính trên bit), để khớp với OP_SHA256 của Bitcoin HTLC.
Bản cũ dùng toàn SHA256: backup/zkcp_sha256_demo.py

Hệ proof: ZKBoo (MPC-in-the-head) + Fiat-Shamir. Chỉ để học, không dùng cho sản phẩm thật.
"""
import hashlib
import secrets
import sys
import time

ROUNDS = 137                 # xác suất gian lận mỗi vòng 2/3  ->  (2/3)^137 ~ 2^-80
ALL = (1 << ROUNDS) - 1      # phần SHA256: mỗi dây chứa ROUNDS bit, chạy mọi vòng song song
P = 21888242871839275222246405745257275088548364400416034343698204186575808495617  # BN254


# ====================== 1A. CIRCUIT SHA256: chỉ gồm XOR và AND ======================

def root(n, e):
    """Căn bậc e (phần nguyên), để tính các hằng số của SHA256."""
    lo, hi = 0, 1 << (n.bit_length() // e + 1)
    while lo < hi:
        mid = (lo + hi + 1) // 2
        lo, hi = (mid, hi) if mid**e <= n else (lo, mid - 1)
    return lo


PRIMES = [n for n in range(2, 312) if all(n % i for i in range(2, n))]
K = [root(n << 96, 3) & 0xFFFFFFFF for n in PRIMES]
IV = [root(n << 64, 2) & 0xFFFFFFFF for n in PRIMES[:8]]


def sha256_circuit(G, bits):
    """SHA256 viết bằng cổng logic. bits là danh sách dây, bit cao đứng trước."""
    def word(n):
        return [G.one if n >> i & 1 else G.zero for i in range(31, -1, -1)]

    def xor(*ws):
        out = ws[0]
        for w in ws[1:]:
            out = [G.xor(a, b) for a, b in zip(out, w)]
        return out

    def land(x, y):
        return [G.land(a, b) for a, b in zip(x, y)]

    def rotr(w, n):
        return w[-n:] + w[:-n]

    def shr(w, n):
        return [G.zero] * n + w[:-n]

    def add(*ws):                                    # cộng mod 2^32
        x = ws[0]
        for y in ws[1:]:
            carry, out = G.zero, [None] * 32
            for i in range(31, -1, -1):
                ac, bc = G.xor(x[i], carry), G.xor(y[i], carry)
                out[i] = G.xor(ac, y[i])
                if i:
                    carry = G.xor(G.land(ac, bc), carry)
            x = out
        return x

    n = len(bits)
    pad = "1" + "0" * ((447 - n) % 512) + format(n, "064b")
    bits = bits + [G.one if b == "1" else G.zero for b in pad]
    H = [word(v) for v in IV]
    for start in range(0, len(bits), 512):
        w = [bits[start + i:start + i + 32] for i in range(0, 512, 32)]
        for i in range(16, 64):
            s0 = xor(rotr(w[i-15], 7), rotr(w[i-15], 18), shr(w[i-15], 3))
            s1 = xor(rotr(w[i-2], 17), rotr(w[i-2], 19), shr(w[i-2], 10))
            w.append(add(w[i-16], s0, w[i-7], s1))
        a, b, c, d, e, f, g, h = H
        for i in range(64):
            S1 = xor(rotr(e, 6), rotr(e, 11), rotr(e, 25))
            ch = xor(g, land(e, xor(f, g)))
            t1 = add(h, S1, ch, word(K[i]), w[i])
            S0 = xor(rotr(a, 2), rotr(a, 13), rotr(a, 22))
            maj = xor(a, land(xor(a, b), xor(a, c)))
            a, b, c, d, e, f, g, h = add(t1, S0, maj), a, b, c, add(d, t1), e, f, g
        H = [add(x, y) for x, y in zip(H, (a, b, c, d, e, f, g, h))]
    return sum(H, [])


# ====================== 1B. CIRCUIT POSEIDON: cộng và nhân mod P ======================

T, FULL, PARTIAL = 3, 8, 57
MULS_PER_PERM = 3 * (T * FULL + PARTIAL)             # x^5 cần 3 phép nhân


def poseidon_constants():
    """Sinh hằng số bằng Grain LFSR theo bài báo Poseidon (trùng với circomlib)."""
    init = "01" + "0000" + format(254, "012b") + format(T, "012b")
    state = [int(b) for b in init + format(FULL, "010b") + format(PARTIAL, "010b") + "1" * 30]

    def step():
        bit = state[62] ^ state[51] ^ state[38] ^ state[23] ^ state[13] ^ state[0]
        state.append(bit)
        state.pop(0)
        return bit

    def number():
        n = count = 0
        while count < 254:
            keep, bit = step(), step()
            if keep:
                n, count = n << 1 | bit, count + 1
        return n

    for _ in range(160):
        step()
    consts = []
    while len(consts) < T * (FULL + PARTIAL):
        n = number()
        if n < P:
            consts.append(n)
    xs, ys = [number() % P for _ in range(T)], [number() % P for _ in range(T)]
    return consts, [[pow(x + y, -1, P) for y in ys] for x in xs]


RC, MDS = poseidon_constants()


def permute(F, state):
    def pow5(x):
        x2 = F.mul(x, x)
        return F.mul(F.mul(x2, x2), x)

    for r in range(FULL + PARTIAL):
        state = [F.linear([x], [1], RC[r * T + i]) for i, x in enumerate(state)]
        full = r < FULL // 2 or r >= FULL // 2 + PARTIAL
        state = [pow5(x) if full or i == 0 else x for i, x in enumerate(state)]
        state = [F.linear(state, row) for row in MDS]
    return state


HASH_TAG, ENC_TAG = 1 << 64, 2 << 64                 # tách biệt hai cách dùng Poseidon


def poseidon_hash(F, chunks, n_bytes):
    """Sponge: mỗi lần hút 2 khối. Độ dài file nằm trong trạng thái đầu."""
    state = [F.const(HASH_TAG + n_bytes), F.const(0), F.const(0)]
    for i in range(0, max(len(chunks), 1), 2):
        for j, chunk in enumerate(chunks[i:i + 2]):
            state[1 + j] = F.linear([state[1 + j], chunk], [1, 1])
        state = permute(F, state)
    return state[1]


def keystream(F, key, count):
    out = []
    for i in range(0, count, 2):
        out += permute(F, [F.const(ENC_TAG), key, F.const(i // 2)])[1:]
    return out[:count]


# ====================== 1C. MỆNH ĐỀ TRONG SLIDE ======================
# Phần 1 (bit):    h = SHA256(k)
# Phần 2 (mod P):  d = Poseidon(m),  c = m + keystream(k)
# Hai phần dùng CHUNG các mảnh bit của k, nên Alice không thể dùng hai khóa khác nhau.

def key_from_bits(F, bit_shares):
    """Ghép các bit của k (b = b0 ^ b1 ^ b2) thành một số mod P."""
    bits = []
    for b0, b1, b2 in bit_shares:
        for other in (b1, b2):                       # a xor b = a + b - 2ab
            b0 = F.linear([b0, other, F.mul(b0, other)], [1, 1, -2])
        bits.append(b0)
    return F.linear(bits, [1 << i for i in range(len(bits) - 1, -1, -1)])


def field_statement(F, chunks, bit_shares, n_bytes):
    # Không cần ép chunk < 2^248: Bob tự có d của file thật, chunk khác đi nghĩa là va chạm hash.
    key = key_from_bits(F, bit_shares)
    d = poseidon_hash(F, chunks, n_bytes)
    c = [F.linear([m, s], [1, 1]) for m, s in zip(chunks, keystream(F, key, len(chunks)))]
    return [d] + c


# ====================== 2. HỆ PROOF ZKBOO ======================
# Mỗi giá trị được tách thành 3 mảnh ngẫu nhiên do 3 "người ảo" giữ:
#   phần bit: x = x0 ^ x1 ^ x2          phần mod P: x = x0 + x1 + x2
# Bob chỉ được xem 2 trong 3 người, nên thấy tính toán đúng mà không ghép lại được x.

class CountGates:
    """Chạy thử circuit để đếm số cổng AND."""
    zero = one = 0

    def __init__(self):
        self.ands = 0

    def xor(self, x, y):
        return 0

    def land(self, x, y):
        self.ands += 1
        return 0


class ProverGates:
    zero, one = (0, 0, 0), (ALL, 0, 0)

    def __init__(self, tapes):
        self.tapes = zip(*tapes)
        self.views = ([], [], [])

    def xor(self, x, y):
        return x[0] ^ y[0], x[1] ^ y[1], x[2] ^ y[2]

    def land(self, x, y):
        r = next(self.tapes)
        z = tuple(x[i] & y[i] ^ x[i-2] & y[i] ^ x[i] & y[i-2] ^ r[i] ^ r[i-2]
                  for i in range(3))                 # chỉ số i-2 chính là người i+1
        for view, share in zip(self.views, z):
            view.append(share)
        return z


class VerifierGates:
    """Tính lại người e; các cổng AND của người e+1 lấy từ proof."""
    zero = (0, 0)

    def __init__(self, tape_a, tape_b, view_b, one):
        self.data = zip(tape_a, tape_b, view_b)
        self.view_a = []
        self.one = one

    def xor(self, x, y):
        return x[0] ^ y[0], x[1] ^ y[1]

    def land(self, x, y):
        ra, rb, zb = next(self.data)
        za = x[0] & y[0] ^ x[1] & y[0] ^ x[0] & y[1] ^ ra ^ rb
        self.view_a.append(za)
        return za, zb


def transpose(numbers, width):
    rows = [format(n, f"0{width}b") for n in numbers]
    return [int("".join(col), 2) for col in zip(*rows)]


class Field:
    """Phép tuyến tính mod P: mỗi người tự làm trên mảnh của mình."""
    parties = (0,)

    def linear(self, wires, coeffs, const=0):
        out = [sum(c * x for c, x in zip(coeffs, xs)) for xs in zip(*wires)]
        if const and 0 in self.parties:              # hằng số chỉ cộng vào mảnh của người 0
            out[self.parties.index(0)] += const
        return tuple(x % P for x in out)

    def const(self, n):
        return tuple(n if p == 0 else 0 for p in self.parties)

    def mul(self, x, y):                             # tính thường, không chia mảnh
        return (x[0] * y[0] % P,)


class ProverField(Field):
    parties = (0, 1, 2)

    def __init__(self, tapes):
        self.tapes = zip(*tapes)
        self.views = ([], [], [])

    def mul(self, x, y):
        x0, x1, x2 = x
        y0, y1, y2 = y
        r0, r1, r2 = next(self.tapes)
        z = ((x0 * y0 + x1 * y0 + x0 * y1 + r0 - r1) % P,
             (x1 * y1 + x2 * y1 + x1 * y2 + r1 - r2) % P,
             (x2 * y2 + x0 * y2 + x2 * y0 + r2 - r0) % P)
        for view, share in zip(self.views, z):
            view.append(share)
        return z


class VerifierField(Field):
    def __init__(self, e, tape_a, tape_b, view_b):
        self.parties = (e, (e + 1) % 3)
        self.data = zip(tape_a, tape_b, view_b)
        self.view_a = []

    def mul(self, x, y):
        ra, rb, zb = next(self.data)
        za = (x[0] * y[0] + x[1] * y[0] + x[0] * y[1] + ra - rb) % P
        self.view_a.append(za)
        return za, zb


def split_bits(F, shares):
    """Mảnh bit của k, xem như số mod P: mảnh của người q chỉ người q biết."""
    strings = [format(s, f"0{KEY_BITS}b") for s in shares]
    return [tuple(tuple(int(column[p]) if p == q else 0 for p in F.parties)
                  for q in range(3)) for column in zip(*strings)]


KEY_BITS = 256
_count = CountGates()
sha256_circuit(_count, [0] * KEY_BITS)
N_AND = _count.ands                                  # số cổng AND của SHA256(k)


def n_chunks(n_bytes):
    return (n_bytes + 30) // 31


def count_muls(n_bytes):
    n = n_chunks(n_bytes)
    return 2 * KEY_BITS + MULS_PER_PERM * (max((n + 1) // 2, 1) + (n + 1) // 2)


def pack(numbers):
    return b"".join(x.to_bytes(32, "big") for x in numbers)


def bit_tape(seed):
    return int.from_bytes(hashlib.shake_256(b"bit" + seed).digest((N_AND + 7) // 8), "big") >> (-N_AND % 8)


def field_tape(seed, n):
    data = hashlib.shake_256(b"field" + seed).digest(48 * n)
    return [int.from_bytes(data[i:i + 48], "big") % P for i in range(0, 48 * n, 48)]


def commit(seed, k_share, m_share, bit_view, field_view):
    return hashlib.sha256(seed + k_share.to_bytes(32, "big") + pack(m_share)
                          + bit_view.to_bytes((N_AND + 7) // 8, "big") + pack(field_view)).digest()


def challenges(d, h, c, commits, h_shares, f_shares):
    """Fiat-Shamir: hash quyết định Bob xem 2 người nào ở mỗi vòng."""
    data = [b"zkcp-poseidon", d, h, c]
    for j in range(ROUNDS):
        data += [*commits[j], pack(h_shares[j]), *(pack(s) for s in f_shares[j])]
    stream = hashlib.shake_256(b"".join(data)).digest(ROUNDS * 4)
    return [b % 3 for b in stream if b < 252][:ROUNDS]


def prove(m, k, d, h, c):
    n_mul, key, chunks = count_muls(len(m)), int.from_bytes(k, "big"), to_chunks(m)
    seeds = [[secrets.token_bytes(16) for _ in range(3)] for _ in range(ROUNDS)]
    k_shares, m_shares = [], []
    for _ in range(ROUNDS):
        a, b = secrets.randbits(KEY_BITS), secrets.randbits(KEY_BITS)
        k_shares.append((a, b, key ^ a ^ b))
        s0, s1 = ([secrets.randbelow(P) for _ in chunks] for _ in range(2))
        m_shares.append((s0, s1, [(x - y - z) % P for x, y, z in zip(chunks, s0, s1)]))

    # Phần 1: SHA256(k), mọi vòng song song
    G = ProverGates([transpose([bit_tape(s[i]) for s in seeds], N_AND) for i in range(3)])
    out = sha256_circuit(G, list(zip(*(transpose([s[i] for s in k_shares], KEY_BITS) for i in range(3)))))
    h_shares = list(zip(*(transpose([w[i] for w in out], ROUNDS) for i in range(3))))
    bit_views = list(zip(*(transpose(v, ROUNDS) for v in G.views)))

    # Phần 2: Poseidon, từng vòng một
    f_shares, field_views = [], []
    for j in range(ROUNDS):
        F = ProverField([field_tape(s, n_mul) for s in seeds[j]])
        out = field_statement(F, list(zip(*m_shares[j])), split_bits(F, k_shares[j]), len(m))
        f_shares.append(list(zip(*out)))
        field_views.append(F.views)

    commits = [[commit(seeds[j][i], k_shares[j][i], m_shares[j][i], bit_views[j][i], field_views[j][i])
                for i in range(3)] for j in range(ROUNDS)]
    opened = []
    for j, e in enumerate(challenges(d, h, c, commits, h_shares, f_shares)):
        f = (e + 1) % 3
        opened.append((seeds[j][e], seeds[j][f], k_shares[j][e], k_shares[j][f],
                       m_shares[j][e], m_shares[j][f], bit_views[j][f], field_views[j][f]))
    return commits, h_shares, f_shares, opened       # đây là pi


def verify(d, h, c, pi):
    commits, h_shares, f_shares, opened = pi
    if any(len(x) != ROUNDS for x in pi) or len(d) != 32 or len(h) != 32 or len(c) < 4:
        return False
    n_bytes, c_numbers = parse_ciphertext(c)
    n, n_mul = n_chunks(n_bytes), count_muls(n_bytes)
    expected = [int.from_bytes(d, "big")] + c_numbers

    def numbers_ok(xs, length):
        return len(xs) == length and all(0 <= x < P for x in xs)

    if len(c) != 4 + 32 * n or not numbers_ok(expected, n + 1):
        return False
    for j in range(ROUNDS):
        sa, sb, ka, kb, ma, mb, bit_view, field_view = opened[j]
        hs, fs = h_shares[j], f_shares[j]
        if [len(x) for x in commits[j]] != [32] * 3 or len(sa) != 16 or len(sb) != 16:
            return False
        if not (0 <= ka < 1 << KEY_BITS and 0 <= kb < 1 << KEY_BITS and 0 <= bit_view < 1 << N_AND):
            return False
        if not (numbers_ok(ma, n) and numbers_ok(mb, n) and numbers_ok(field_view, n_mul)):
            return False
        # 3 mảnh đầu ra phải ghép lại thành đúng h, d, c
        if len(hs) != 3 or any(not 0 <= x < 1 << 256 for x in hs):
            return False
        if hs[0] ^ hs[1] ^ hs[2] != int.from_bytes(h, "big"):
            return False
        if len(fs) != 3 or not all(numbers_ok(s, n + 1) for s in fs):
            return False
        if [sum(column) % P for column in zip(*fs)] != expected:
            return False

    es = challenges(d, h, c, commits, h_shares, f_shares)
    sa, sb, ka, kb, _, _, bit_view_b, _ = zip(*opened)

    # Phần 1: tính lại SHA256(k)
    one = tuple(int("".join("1" if e == x else "0" for e in es), 2) for x in (0, 2))
    G = VerifierGates(transpose([bit_tape(s) for s in sa], N_AND),
                      transpose([bit_tape(s) for s in sb], N_AND), transpose(bit_view_b, N_AND), one)
    out = sha256_circuit(G, list(zip(transpose(ka, KEY_BITS), transpose(kb, KEY_BITS))))
    h_a, h_b = (transpose([w[i] for w in out], ROUNDS) for i in range(2))
    bit_view_a = transpose(G.view_a, ROUNDS)

    # Phần 2: tính lại Poseidon, rồi đối chiếu niêm phong
    for j, e in enumerate(es):
        f = (e + 1) % 3
        sa, sb, ka, kb, ma, mb, bit_view, field_view = opened[j]
        F = VerifierField(e, field_tape(sa, n_mul), field_tape(sb, n_mul), field_view)
        k_shares = [0, 0, 0]
        k_shares[e], k_shares[f] = ka, kb            # mảnh thứ ba Bob không biết
        out = field_statement(F, list(zip(ma, mb)), split_bits(F, k_shares), n_bytes)
        out_a, out_b = zip(*out)
        if (h_a[j], h_b[j]) != (h_shares[j][e], h_shares[j][f]):
            return False
        if out_a != tuple(f_shares[j][e]) or out_b != tuple(f_shares[j][f]):
            return False
        if commit(sa, ka, ma, bit_view_a[j], F.view_a) != commits[j][e]:
            return False
        if commit(sb, kb, mb, bit_view, field_view) != commits[j][f]:
            return False
    return True


# ====================== 3. MUA BÁN FILE ======================

PLAIN = Field()


def sha256(data):
    return hashlib.sha256(data).digest()


def to_chunks(data):
    return [int.from_bytes(data[i:i + 31], "big") for i in range(0, len(data), 31)]


def file_hash(data):
    """d = Poseidon(m)"""
    return pack(poseidon_hash(PLAIN, [(x,) for x in to_chunks(data)], len(data)))


def plain_keystream(k, count):
    return [x for x, in keystream(PLAIN, (int.from_bytes(k, "big") % P,), count)]


def encrypt(k, data):
    """c = độ dài (4 byte) || các khối (m_i + s_i mod P)"""
    chunks = to_chunks(data)
    stream = plain_keystream(k, len(chunks))
    return len(data).to_bytes(4, "big") + pack((m + s) % P for m, s in zip(chunks, stream))


def parse_ciphertext(c):
    return int.from_bytes(c[:4], "big"), [int.from_bytes(c[i:i + 32], "big") for i in range(4, len(c), 32)]


def decrypt(k, c):
    n, numbers = parse_ciphertext(c)
    out = b""
    for i, (x, s) in enumerate(zip(numbers, plain_keystream(k, len(numbers)))):
        out += ((x - s) % P).to_bytes(32, "big")[-min(31, n - 31 * i):]
    return out


def proof_size(n_bytes):
    n = n_chunks(n_bytes)
    per_round = 96 + 96 + 96 * (n + 1) + 32 + 64 + 64 * n + (N_AND + 7) // 8 + 32 * count_muls(n_bytes)
    return ROUNDS * per_round


def main():
    m = open('./beo.png', 'rb').read()
    if len(sys.argv) > 1:                            # python zkcp_poseidon_demo.py <file>
        with open(sys.argv[1], "rb") as f:
            m = f.read()
    d = file_hash(m)                                 # Bob biết trước d

    # Alice
    k = secrets.token_bytes(32)                      # khóa mới cho mỗi giao dịch
    c, h = encrypt(k, m), sha256(k)
    start = time.perf_counter()
    pi = prove(m, k, d, h, c)
    t_prove = time.perf_counter() - start

    # Bob
    start = time.perf_counter()
    ok = verify(d, h, c, pi)
    t_verify = time.perf_counter() - start
    print(f"File {len(m)} byte, {N_AND:,} cổng AND + {count_muls(len(m)):,} phép nhân mod P")
    print(f"pi khoảng {proof_size(len(m)) / 1024:,.0f} KB, tạo {t_prove:.1f}s, kiểm tra {t_verify:.1f}s\n")
    print("Alice trung thực          :", ok)

    # Alice gian lận
    rac = b"x" * len(m)
    c_rac = encrypt(k, rac)
    print("Tráo c thành file rác     :", verify(d, h, c_rac, pi))
    print("Tạo pi mới từ file rác    :", verify(d, h, c_rac, prove(rac, k, d, h, c_rac)))
    k2 = secrets.token_bytes(32)
    print("h của một khóa khác       :", verify(d, sha256(k2), c, prove(m, k2, d, sha256(k2), c)))

    # Thanh toán (giả lập HTLC): Alice công khai k, blockchain kiểm tra SHA256(k) = h
    assert sha256(k) == h
    file = decrypt(k, c)
    print("\nBob giải mã đúng file     :", file == m)
    print("Poseidon(file) = d        :", file_hash(file) == d)


if __name__ == "__main__":
    main()
