// Ported from DW-303 by mo0kid (https://github.com/mo0kid/DW-303), licensed GPL-3.0.
//
// DW-303 is a circuit-modelled TB-303 voice. This file is a line-by-line port
// of its sound engine (crates dw303-osc, dw303-vcf, dw303-env, dw303-voice, the
// half-band decimator from ravet-signal, and the parameter mapping/output gain
// of dw303-engine) to plain JavaScript. It keeps the upstream operation order
// so that, given the same inputs, it renders the same samples as the Rust code.
//
// This program is free software: you can redistribute it and/or modify it
// under the terms of the GNU General Public License as published by the Free
// Software Foundation, either version 3 of the License, or (at your option)
// any later version. It is distributed WITHOUT ANY WARRANTY; see the GNU
// General Public License (https://www.gnu.org/licenses/) for details.
//
// The elementary functions (exp, log, expm1, exp2, tanh, sin/cos) are ports of
// the Rust `libm` crate (https://github.com/rust-lang/libm, MIT licence), which
// the DW-303 crates call; using them instead of Math.* keeps results bit-equal.
// Their upstream notices are reproduced in the "libm" section below.
//
// No DOM, no imports: runs in an AudioWorkletGlobalScope and in Node.
//
// Usage:
//   const v = new Dw303Voice(sampleRate, { cutoff: 0.6 });
//   v.noteOn(36, accent, slide); ... v.noteOff(); v.process(float32Block);
// Knobs are panel rotations 0..1 (0 = fully counter-clockwise), as on the DW-303.
'use strict';

/* ======================================================================== *
 *  Bit access                                                               *
 * ======================================================================== */
const BITS_F64 = new Float64Array(1);
const BITS_U32 = new Uint32Array(BITS_F64.buffer);
const LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const HI = LITTLE ? 1 : 0;
const LO = LITTLE ? 0 : 1;
function hiWord(x) {
  BITS_F64[0] = x;
  return BITS_U32[HI];
}
function loWord(x) {
  BITS_F64[0] = x;
  return BITS_U32[LO];
}
function fromWords(hi, lo) {
  BITS_U32[HI] = hi >>> 0;
  BITS_U32[LO] = lo >>> 0;
  return BITS_F64[0];
}

/* Rust f64 semantics used by the upstream code. */
function fmax(a, b) {
  return a > b || b !== b ? a : b;
}
function fmin(a, b) {
  return a < b || b !== b ? a : b;
}
function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}
function finite(x) {
  return x - x === 0;
}
function fin(x) {
  return x - x === 0 ? x : 0;
}

/* ======================================================================== *
 *  libm                                                                     *
 *                                                                           *
 *  exp, log, expm1, tanh, k_sin, k_cos, sincos, cos, rem_pio2:              *
 *  ====================================================                     *
 *  Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.        *
 *  Copyright (C) 2004 by Sun Microsystems, Inc. All rights reserved. (exp)  *
 *                                                                           *
 *  Developed at SunSoft, a Sun Microsystems, Inc. business.                 *
 *  Permission to use, copy, modify, and distribute this                     *
 *  software is freely granted, provided that this notice                    *
 *  is preserved.                                                            *
 *  ====================================================                     *
 *  (rem_pio2 optimized by Bruce D. Evans.)                                  *
 *                                                                           *
 *  exp2 (FreeBSD s_exp2.c):                                                 *
 *  Copyright (c) 2005 David Schultz <das@FreeBSD.ORG>                       *
 *  All rights reserved.                                                     *
 *                                                                           *
 *  Redistribution and use in source and binary forms, with or without       *
 *  modification, are permitted provided that the following conditions      *
 *  are met:                                                                 *
 *  1. Redistributions of source code must retain the above copyright        *
 *     notice, this list of conditions and the following disclaimer.         *
 *  2. Redistributions in binary form must reproduce the above copyright     *
 *     notice, this list of conditions and the following disclaimer in the  *
 *     documentation and/or other materials provided with the distribution.  *
 *                                                                           *
 *  THIS SOFTWARE IS PROVIDED BY THE AUTHOR AND CONTRIBUTORS ``AS IS'' AND   *
 *  ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE    *
 *  IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR       *
 *  PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE AUTHOR OR CONTRIBUTORS BE *
 *  LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR      *
 *  CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF     *
 *  SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS *
 *  INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN  *
 *  CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)  *
 *  ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF   *
 *  THE POSSIBILITY OF SUCH DAMAGE.                                          *
 *                                                                           *
 *  Rust port (rust-lang/libm), MIT licence:                                 *
 *  Permission is hereby granted, free of charge, to any person obtaining a  *
 *  copy of this software and associated documentation files (the            *
 *  "Software"), to deal in the Software without restriction, including      *
 *  without limitation the rights to use, copy, modify, merge, publish,      *
 *  distribute, sublicense, and/or sell copies of the Software, and to       *
 *  permit persons to whom the Software is furnished to do so, subject to    *
 *  the following conditions: The above copyright notice and this permission *
 *  notice shall be included in all copies or substantial portions of the    *
 *  Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY      *
 *  KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF *
 *  MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.   *
 *  IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY     *
 *  CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,     *
 *  TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE        *
 *  SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.                   *
 * ======================================================================== */
const X1P1023 = fromWords(0x7fe00000, 0);
const X1P_969 = fromWords(0x03600000, 0); // 2^-1022 * 2^53

function scalbn(x, n) {
  if (n > 1023) {
    x *= X1P1023;
    n -= 1023;
    if (n > 1023) {
      x *= X1P1023;
      n -= 1023;
      if (n > 1023) n = 1023;
    }
  } else if (n < -1022) {
    x *= X1P_969;
    n += 969;
    if (n < -1022) {
      x *= X1P_969;
      n += 969;
      if (n < -1022) n = -1022;
    }
  }
  return x * fromWords((0x3ff + n) << 20, 0);
}

const LN2HI = 6.93147180369123816490e-1;
const LN2LO = 1.90821492927058770002e-10;
const INVLN2 = 1.44269504088896338700e0;

function exp(x) {
  const P1 = 1.66666666666666019037e-1;
  const P2 = -2.77777777770155933842e-3;
  const P3 = 6.61375632143793436117e-5;
  const P4 = -1.65339022054652515390e-6;
  const P5 = 4.13813679705723846039e-8;
  let hx = hiWord(x);
  const sign = hx >>> 31;
  hx &= 0x7fffffff;
  if (hx >= 0x4086232b) {
    if (x !== x) return x;
    if (x > 709.782712893383973096) return x * X1P1023;
    if (x < -708.39641853226410622 && x < -745.13321910194110842) return 0;
  }
  let hi;
  let lo;
  let k;
  if (hx > 0x3fd62e42) {
    if (hx >= 0x3ff0a2b2) k = Math.trunc(INVLN2 * x + (sign ? -0.5 : 0.5));
    else k = 1 - sign - sign;
    hi = x - k * LN2HI;
    lo = k * LN2LO;
    x = hi - lo;
  } else if (hx > 0x3e300000) {
    k = 0;
    hi = x;
    lo = 0;
  } else {
    return 1 + x;
  }
  const xx = x * x;
  const c = x - xx * (P1 + xx * (P2 + xx * (P3 + xx * (P4 + xx * P5))));
  const y = 1 + ((x * c) / (2 - c) - lo + hi);
  return k === 0 ? y : scalbn(y, k);
}

function log(x) {
  const LG1 = 6.666666666666735130e-1;
  const LG2 = 3.999999999940941908e-1;
  const LG3 = 2.857142874366239149e-1;
  const LG4 = 2.222219843214978396e-1;
  const LG5 = 1.818357216161805012e-1;
  const LG6 = 1.531383769920937332e-1;
  const LG7 = 1.479819860511658591e-1;
  let hx = hiWord(x);
  let lo = loWord(x);
  let k = 0;
  if (hx < 0x00100000 || hx >>> 31 !== 0) {
    if (((hx << 1) | lo) === 0) return -1 / (x * x);
    if (hx >>> 31 !== 0) return (x - x) / 0;
    k -= 54;
    x *= fromWords(0x43500000, 0);
    hx = hiWord(x);
    lo = loWord(x);
  } else if (hx >= 0x7ff00000) {
    return x;
  } else if (hx === 0x3ff00000 && lo === 0) {
    return 0;
  }
  hx = (hx + (0x3ff00000 - 0x3fe6a09e)) >>> 0;
  k += (hx >>> 20) - 0x3ff;
  hx = (hx & 0x000fffff) + 0x3fe6a09e;
  x = fromWords(hx, lo);
  const f = x - 1;
  const hfsq = 0.5 * f * f;
  const s = f / (2 + f);
  const z = s * s;
  const w = z * z;
  const t1 = w * (LG2 + w * (LG4 + w * LG6));
  const t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
  const r = t2 + t1;
  const dk = k;
  return s * (hfsq + r) + dk * LN2LO - hfsq + f + dk * LN2HI;
}

function expm1(x) {
  const Q1 = -3.33333333333331316428e-2;
  const Q2 = 1.58730158725481460165e-3;
  const Q3 = -7.93650757867487942473e-5;
  const Q4 = 4.00821782732936239552e-6;
  const Q5 = -2.01099218183624371326e-7;
  const rawHi = hiWord(x);
  const hx = rawHi & 0x7fffffff;
  const sign = rawHi >>> 31;
  let hi;
  let lo;
  let k;
  let c;
  if (hx >= 0x4043687a) {
    if (x !== x) return x;
    if (sign !== 0) return -1;
    if (x > 7.09782712893383973096e2) return x * X1P1023;
  }
  if (hx > 0x3fd62e42) {
    if (hx < 0x3ff0a2b2) {
      if (sign === 0) {
        hi = x - LN2HI;
        lo = LN2LO;
        k = 1;
      } else {
        hi = x + LN2HI;
        lo = -LN2LO;
        k = -1;
      }
    } else {
      k = Math.trunc(INVLN2 * x + (sign !== 0 ? -0.5 : 0.5));
      const t = k;
      hi = x - t * LN2HI;
      lo = t * LN2LO;
    }
    x = hi - lo;
    c = hi - x - lo;
  } else if (hx < 0x3c900000) {
    return x;
  } else {
    c = 0;
    k = 0;
  }
  const hfx = 0.5 * x;
  const hxs = x * hfx;
  const r1 = 1 + hxs * (Q1 + hxs * (Q2 + hxs * (Q3 + hxs * (Q4 + hxs * Q5))));
  const t = 3 - r1 * hfx;
  let e = hxs * ((r1 - t) / (6 - x * t));
  if (k === 0) return x - (x * e - hxs);
  e = x * (e - c) - c;
  e -= hxs;
  if (k === -1) return 0.5 * (x - e) - 0.5;
  if (k === 1) {
    if (x < -0.25) return -2 * (e - (x + 0.5));
    return 1 + 2 * (x - e);
  }
  const twopk = fromWords((0x3ff + k) << 20, 0);
  let y;
  if (k < 0 || k > 56) {
    y = x - e + 1;
    if (k === 1024) y = y * 2 * X1P1023;
    else y = y * twopk;
    return y - 1;
  }
  const uf = fromWords((0x3ff - k) << 20, 0);
  if (k < 20) y = (x - e + (1 - uf)) * twopk;
  else y = (x - (e + uf) + 1) * twopk;
  return y;
}

function tanh(x) {
  let hx = hiWord(x);
  const sign = hx >>> 31 !== 0;
  hx &= 0x7fffffff;
  x = Math.abs(x);
  const w = hx;
  let t;
  if (w > 0x3fe193ea) {
    if (w > 0x40340000) {
      t = 1 - 0 / x;
    } else {
      t = expm1(2 * x);
      t = 1 - 2 / (t + 2);
    }
  } else if (w > 0x3fd058ae) {
    t = expm1(2 * x);
    t = t / (t + 2);
  } else if (w >= 0x00100000) {
    t = expm1(-2 * x);
    t = -t / (t + 2);
  } else {
    t = x;
  }
  return sign ? -t : t;
}

const EXP2_HEX =
  '3fe6a09e667f3d5d3d398800000000003fe6b052fa7517443cd80000000000003fe6c012750bd9febd287800000000003fe6cfdcddd476bf3d1ec00000000000' +
  '3fe6dfb23c651a29bcd80000000000003fe6ef9298593ae3bcbc0000000000003fe6ff7df9519386bd2fd800000000003fe70f7466f42da3bd2c880000000000' +
  '3fe71f75e8ec5fc33d13c000000000003fe72f8286eacf05bd383000000000003fe73f9a48a58152bd00c000000000003fe74fbd35d7ccfc3d2f880000000000' +
  '3fe75feb564267f13d03e000000000003fe77024b1ab6d48bd27d000000000003fe780694fde5d38bcdd0000000000003fe790b938ac1d003ce3000000000000' +
  '3fe7a11473eb0178bced0000000000003fe7b17b0976d0603d204000000000003fe7c1ed0130c1333ca00000000000003fe7d26a62ff8636bd26900000000000' +
  '3fe7e2f336cf4e3bbd02e000000000003fe7f3878491c3e8bd245800000000003fe80427543e1b4e3d330000000000003fe814d2add1071a3d0f000000000000' +
  '3fe82589994ccd7ebd21c000000000003fe8364c1eb942d03d29d000000000003fe8471a4623cab53d471000000000003fe857f4179f5bbc3d22600000000000' +
  '3fe868d99b4491afbd32c400000000003fe879cad931a395bd230000000000003fe88ac7d98a65b8bd2a8000000000003fe89bd0a4785800bced000000000000' +
  '3fe8ace5422aa2233d332800000000003fe8be05bad619fa3d42b400000000003fe8cf3216b54383bd2ed000000000003fe8e06a5e08664cbd20500000000000' +
  '3fe8f1ae991578073d282800000000003fe902fed0282c0ebd1cb000000000003fe9145b0b91ff96bd05e000000000003fe925c353aa2ff93cf5400000000000' +
  '3fe93737b0cdc64a3d172000000000003fe948b82b5f98aebd090000000000003fe95a44cbc852cb3d256800000000003fe96bdd9a766f21bd36d00000000000' +
  '3fe97d829fde4e2abd010000000000003fe98f33e47a23a33d2d0000000000003fe9a0f170ca0604bd38a400000000003fe9b2bb4d53ff893d355c0000000000' +
  '3fe9c49182a3f15b3d26b800000000003fe9d674194bb8c5bcec0000000000003fe9e86319e3238e3d17d000000000003fe9fa5e8d07f3023d16400000000000' +
  '3fea0c667b5de54dbcf50000000000003fea1e7aed8eb8f63d09e000000000003fea309bec4a2e273d2ad800000000003fea42c980460a5dbd1af00000000000' +
  '3fea5503b23e259b3d0b6000000000003fea674a8af462133d388800000000003fea799e1330b3a73d112000000000003fea8bfe53c12e8d3d06c00000000000' +
  '3fea9e6b5579fcd2bd29b800000000003feab0e521356fb83d2b7000000000003feac36bbfd3f3813cd90000000000003fead5ff3a3c27803ce4000000000000' +
  '3feae89f995ad2a3bd2c9000000000003feafb4ce622f3673d165000000000003feb0e07298db7903d2fd400000000003feb20ce6c9a89a93d12700000000000' +
  '3feb33a2b84f1a4b3d4d4700000000003feb468415b747e7bd383800000000003feb59728de5593a3c980000000000003feb6c6e29f1c56a3d0ad00000000000' +
  '3feb7f76f2fb5e503cde8000000000003feb928cf22749b2bd04c000000000003feba5b030a10603bd0d7000000000003febb8e0b79a6f663d0d900000000000' +
  '3febcc1e904bc1ff3d02a000000000003febdf69c3f3a16fbd1f7800000000003febf2c25bd71db8bd10a000000000003fec06286141b2e9bd11400000000000' +
  '3fec199bdd8552e03d0be000000000003fec2d1cd9fa64eebd094000000000003fec40ab5fffd02fbd0ed000000000003fec544778fafd153d39660000000000' +
  '3fec67f12e57d0cbbd1a1000000000003fec7ba88988c1b6bd584580000000003fec8f6d9406e733bd1a4800000000003feca3405751c4df3ccb000000000000' +
  '3fecb720dcef90943d014000000000003feccb0f2e6d16893cf02000000000003fecdf0b555dc4123cf36000000000003fecf3155b5bab3bbd06900000000000' +
  '3fed072d4a0789bc3d09a000000000003fed1b532b08c8fabd15e000000000003fed2f87080d8a853d1d2800000000003fed43c8eacaa2033d01a00000000000' +
  '3fed5818dcfba4913cdf0000000000003fed6c76e862e6a1bd03a000000000003fed80e316c9834ebd0cd800000000003fed955d71ff60903cf4c00000000000' +
  '3feda9e603db32ae3cff9000000000003fedbe7cd63a83253ce98000000000003fedd321f301b445bcf52000000000003fede7d5641c05bfbd1d700000000000' +
  '3fedfc97337b9aecbd161400000000003fee11676b197d5e3d0b4800000000003fee264614f5a3e73d40ce00000000003fee3b333b16ee5c3d0c680000000000' +
  '3fee502ee78b3fb4bd093000000000003fee653924676d68bce50000000000003fee7a51fbc74c44bd07f800000000003fee8f7977cdb726bcf3700000000000' +
  '3feea4afa2a490e83ce5d000000000003feeb9f4867ccae43d161a00000000003feecf482d8e680d3cf55000000000003feee4aaa21885143cc6400000000000' +
  '3feefa1bee615a13bcee8000000000003fef0f9c1cb64106bcfa8800000000003fef252b376bb963bd2c9000000000003fef3ac948dd72753caa000000000000' +
  '3fef50765b6e4524bcf4f000000000003fef6632798844fd3cca8000000000003fef7bfdad9cbe383cfabc00000000003fef91d802243c82bcd4600000000000' +
  '3fefa7c1819e908ebd0b0c00000000003fefbdba3692d511bcc0e000000000003fefd3c22b8f7194bd10de80000000003fefe9d96b2a23ee3cee430000000000' +
  '3ff000000000000000000000000000003ff00b1afa5abcbebcb34000000000003ff0163da9fb3303bd121700000000003ff02168143b02823cba400000000000' +
  '3ff02c9a3e77806c3cef9800000000003ff037d42e11bbcabcc74000000000003ff04315e86e7f893cd83000000000003ff04e5f72f65467bd1a3f0000000000' +
  '3ff059b0d315855abd028400000000003ff0650a0e3c1f953cf16000000000003ff0706b29ddf71a3d152400000000003ff07bd42b72a82dbce9a00000000000' +
  '3ff0874518759bd03ce64000000000003ff092bdf66607c8bd007800000000003ff09e3ecac6f383bc980000000000003ff0a9c79b1f39303cffa00000000000' +
  '3ff0b5586cf988fcbcfac800000000003ff0c0f145e46c8a3cd9c000000000003ff0cc922b7248163d052000000000003ff0d83b23395dd8bcfad00000000000' +
  '3ff0e3ec32d3d1f33d1bac00000000003ff0efa55fdfa9a6bd04e800000000003ff0fb66affed2f0bd0d3000000000003ff1073028d7234b3cf1500000000000' +
  '3ff11301d0125b5b3cec0000000000003ff11edbab5e2af93d16bc00000000003ff12abdc06c31d53ce84000000000003ff136a814f2047dbd0ed00000000000' +
  '3ff1429aaea92de93ce8e000000000003ff14e95934f31383ceb4000000000003ff15a98c8a58e713d053000000000003ff166a45471c3df3d03380000000000' +
  '3ff172b83c7d52113d28d400000000003ff17ed48695bb9fbd05d000000000003ff18af9388c8d93bd1c8800000000003ff1972658375d663d11f00000000000' +
  '3ff1a35beb6fcba73d104800000000003ff1af99f81387e3bd473900000000003ff1bbe084045d543d24e400000000003ff1c82f95281c43bd0a200000000000' +
  '3ff1d4873168b9b23ce38000000000003ff1e0e75eb440313ceac000000000003ff1ed5022fcd9383d019000000000003ff1f9c18438cdf7bd1b780000000000' +
  '3ff2063b88628d8f3d2d9400000000003ff212be3578a81e3cd80000000000003ff21f49917ddd413d2b3400000000003ff22bdda27913233d19f80000000000' +
  '3ff2387a6e7561e7bd19c800000000003ff2451ffb8214273d023000000000003ff251ce4fb2a602bd134800000000003ff25e85711eceb03d12700000000000' +
  '3ff26b4565e27d163d11d000000000003ff2780e341de00f3d31ee00000000003ff284dfe1f5633ebd14c000000000003ff291ba7591bb30bd13d80000000000' +
  '3ff29e9df51fdf093d08b000000000003ff2ab8a66d10e9bbd227c00000000003ff2b87fd0dada3a3d2a3400000000003ff2c57e39771af9bd10800000000000' +
  '3ff2d285a6e402d9bd0ed000000000003ff2df961f641579bcf42000000000003ff2ecafa93e2ecfbd249800000000003ff2f9d24abd8822bd16300000000000' +
  '3ff306fe0a31b625bd323600000000003ff31432edeea50bbd70df80000000003ff32170fc4cd7b8bd224800000000003ff32eb83ba8e9a2bd25980000000000' +
  '3ff33c08b26417663d1ed000000000003ff3496266e3fa27bcdc0000000000003ff356c55f929f0fbd30d800000000003ff36431a2de88b93d22c80000000000' +
  '3ff371a7373aaa393d206000000000003ff37f26231e74febd166000000000003ff38cae6d05d838bd0ae000000000003ff39a401b713ec3bd44720000000000' +
  '3ff3a7db34e5a0203d082000000000003ff3b57fbfec6e953d3e8000000000003ff3c32dc313a8f23cef8000000000003ff3d0e544ede122bd17a00000000000' +
  '3ff3dea64c1234bb3d263000000000003ff3ec70df1c4eccbd48a600000000003ff3fa4504ac7e8cbd3cdc00000000003ff40822c367a0bb3d25b80000000000' +
  '3ff4160a21f72e953d1ec000000000003ff423fb27094646bd136000000000003ff431f5d950a9203d239800000000003ff43ffa3f84b9eb3cfa000000000000' +
  '3ff44e0860618919bcf6c000000000003ff45c2042a7d201bd0bc000000000003ff46a41ed1d0016bd128000000000003ff4786d668b33263d30e00000000000' +
  '3ff486a2b5c13c00bd2d4000000000003ff494e1e192af043d0c2000000000003ff4a32af0d7d372bd1e5000000000003ff4b17dea6db8013d07800000000000' +
  '3ff4bfdad53629e1bd138000000000003ff4ce41b817c1323d008000000000003ff4dcb299fddddb3d2c7000000000003ff4eb2d81d8ab96bd1ce00000000000' +
  '3ff4f9b2769d2d023d192000000000003ff508417f4531c1bd08c000000000003ff516daa2cf662abcfa0000000000003ff5257de83f51ea3d4a080000000000' +
  '3ff5342b569d4edabd26d800000000003ff542e2f4f6ac1abd324400000000003ff551a4ca5d94db3d483c00000000003ff56070dde9116b3d24b00000000000' +
  '3ff56f4736b529de3d415a00000000003ff57e27dbe2c40ebd29e000000000003ff58d12d497c76fbd230800000000003ff59c0827ff0b4c3d4dec0000000000' +
  '3ff5ab07dd485427bcc40000000000003ff5ba11fba87af43d300800000000003ff5c9268a59460bbd26c800000000003ff5d84590998e3f3d469a0000000000' +
  '3ff5e76f15ad20e1bd1b4000000000003ff5f6a320dcebca3d177000000000003ff605e1b976dcb83d26f800000000003ff6152ae6cdf7153d01000000000000' +
  '3ff6247eb03a5531bd15d000000000003ff633dd1d1929b5bd12d000000000003ff6434634ccc313bcea8000000000003ff652b9febc8efabd28600000000000' +
  '3ff66238825533973d71fe00000000003ff671c1c708328ebd372000000000003ff68155d44ca97e3ce68000000000003ff690f4b19e9471bd29780000000000';
const EXP2_TBL = new Float64Array(512);
for (let i = 0; i < 512; i++) {
  const h = EXP2_HEX.substr(i * 16, 16);
  EXP2_TBL[i] = fromWords(parseInt(h.substr(0, 8), 16), parseInt(h.substr(8, 8), 16));
}
const EXP2_REDUX = fromWords(0x43380000, 0) / 256;
const EXP2_P1 = fromWords(0x3fe62e42, 0xfefa39ef);
const EXP2_P2 = fromWords(0x3fcebfbd, 0xff82c575);
const EXP2_P3 = fromWords(0x3fac6b08, 0xd704a0a6);
const EXP2_P4 = fromWords(0x3f83b2ab, 0x88f70400);
const EXP2_P5 = fromWords(0x3f55d880, 0x03875c74);

function exp2(x) {
  const ui = hiWord(x);
  const ix = ui & 0x7fffffff;
  if (ix >= 0x408ff000) {
    if (ix >= 0x40900000 && ui >>> 31 === 0) return x * X1P1023;
    if (ix >= 0x7ff00000) return -1 / x;
    if (ui >>> 31 !== 0 && x <= -1075) return 0;
  } else if (ix < 0x3c900000) {
    return 1 + x;
  }
  const sum = x + EXP2_REDUX;
  let i0 = (loWord(sum) + 128) >>> 0;
  const ku = (i0 - (i0 % 256)) >>> 0;
  const ki = (ku | 0) / 256;
  i0 %= 256;
  const uf = sum - EXP2_REDUX;
  let z = x - uf;
  const t = EXP2_TBL[2 * i0];
  z -= EXP2_TBL[2 * i0 + 1];
  const r = t + t * z * (EXP2_P1 + z * (EXP2_P2 + z * (EXP2_P3 + z * (EXP2_P4 + z * EXP2_P5))));
  return scalbn(r, ki);
}

function kSin(x, y, iy) {
  const S1 = -1.66666666666666324348e-1;
  const S2 = 8.33333333332248946124e-3;
  const S3 = -1.98412698298579493134e-4;
  const S4 = 2.75573137070700676789e-6;
  const S5 = -2.50507602534068634195e-8;
  const S6 = 1.58969099521155010221e-10;
  const z = x * x;
  const w = z * z;
  const r = S2 + z * (S3 + z * S4) + z * w * (S5 + z * S6);
  const v = z * x;
  if (iy === 0) return x + v * (S1 + z * r);
  return x - (z * (0.5 * y - v * r) - y - v * S1);
}

function kCos(x, y) {
  const C1 = 4.16666666666666019037e-2;
  const C2 = -1.38888888888741095749e-3;
  const C3 = 2.48015872894767294178e-5;
  const C4 = -2.75573143513906633035e-7;
  const C5 = 2.08757232129817482790e-9;
  const C6 = -1.13596475577881948265e-11;
  const z = x * x;
  let w = z * z;
  const r = z * (C1 + z * (C2 + z * C3)) + w * w * (C4 + z * (C5 + z * C6));
  const hz = 0.5 * z;
  w = 1 - hz;
  return w + (1 - w - hz + (z * r - x * y));
}

// rem_pio2 results (n, y0, y1).
let RP_N = 0;
let RP_Y0 = 0;
let RP_Y1 = 0;
const PIO2_1 = 1.57079632673412561417e0;
const PIO2_1T = 6.07710050650619224932e-11;
const PIO2_2 = 6.07710050630396597660e-11;
const PIO2_2T = 2.02226624879595063154e-21;
const PIO2_3 = 2.02226624871116645580e-21;
const PIO2_3T = 8.47842766036889956997e-32;

function remPio2Medium(x, ix) {
  const TO_INT = 1.5 / 2.2204460492503131e-16;
  const INV_PIO2 = 6.36619772367581382433e-1;
  const tmp = x * INV_PIO2 + TO_INT;
  const fn = tmp - TO_INT;
  const n = Math.trunc(fn);
  let r = x - fn * PIO2_1;
  let w = fn * PIO2_1T;
  let y0 = r - w;
  const ex = ix >>> 20;
  let ey = (hiWord(y0) >>> 20) & 0x7ff;
  if (ex - ey > 16) {
    let t = r;
    w = fn * PIO2_2;
    r = t - w;
    w = fn * PIO2_2T - (t - r - w);
    y0 = r - w;
    ey = (hiWord(y0) >>> 20) & 0x7ff;
    if (ex - ey > 49) {
      t = r;
      w = fn * PIO2_3;
      r = t - w;
      w = fn * PIO2_3T - (t - r - w);
      y0 = r - w;
    }
  }
  RP_N = n;
  RP_Y0 = y0;
  RP_Y1 = r - y0 - w;
}

// Returns false for |x| >= 2^20*(pi/2) (the large-argument path is not
// ported; the voice never produces such arguments).
function remPio2(x) {
  const raw = hiWord(x);
  const sign = raw >>> 31;
  const ix = raw & 0x7fffffff;
  let z;
  if (ix <= 0x400f6a7a) {
    if ((ix & 0xfffff) === 0x921fb) {
      remPio2Medium(x, ix);
      return true;
    }
    if (ix <= 0x4002d97c) {
      if (sign === 0) {
        z = x - PIO2_1;
        RP_Y0 = z - PIO2_1T;
        RP_Y1 = z - RP_Y0 - PIO2_1T;
        RP_N = 1;
      } else {
        z = x + PIO2_1;
        RP_Y0 = z + PIO2_1T;
        RP_Y1 = z - RP_Y0 + PIO2_1T;
        RP_N = -1;
      }
    } else if (sign === 0) {
      z = x - 2 * PIO2_1;
      RP_Y0 = z - 2 * PIO2_1T;
      RP_Y1 = z - RP_Y0 - 2 * PIO2_1T;
      RP_N = 2;
    } else {
      z = x + 2 * PIO2_1;
      RP_Y0 = z + 2 * PIO2_1T;
      RP_Y1 = z - RP_Y0 + 2 * PIO2_1T;
      RP_N = -2;
    }
    return true;
  }
  if (ix <= 0x401c463b) {
    if (ix <= 0x4015fdbc) {
      if (ix === 0x4012d97c) {
        remPio2Medium(x, ix);
        return true;
      }
      if (sign === 0) {
        z = x - 3 * PIO2_1;
        RP_Y0 = z - 3 * PIO2_1T;
        RP_Y1 = z - RP_Y0 - 3 * PIO2_1T;
        RP_N = 3;
      } else {
        z = x + 3 * PIO2_1;
        RP_Y0 = z + 3 * PIO2_1T;
        RP_Y1 = z - RP_Y0 + 3 * PIO2_1T;
        RP_N = -3;
      }
    } else {
      if (ix === 0x401921fb) {
        remPio2Medium(x, ix);
        return true;
      }
      if (sign === 0) {
        z = x - 4 * PIO2_1;
        RP_Y0 = z - 4 * PIO2_1T;
        RP_Y1 = z - RP_Y0 - 4 * PIO2_1T;
        RP_N = 4;
      } else {
        z = x + 4 * PIO2_1;
        RP_Y0 = z + 4 * PIO2_1T;
        RP_Y1 = z - RP_Y0 + 4 * PIO2_1T;
        RP_N = -4;
      }
    }
    return true;
  }
  if (ix < 0x413921fb) {
    remPio2Medium(x, ix);
    return true;
  }
  return false;
}

// sincos results.
let SC_S = 0;
let SC_C = 0;
function sincos(x) {
  const ix = hiWord(x) & 0x7fffffff;
  if (ix <= 0x3fe921fb) {
    if (ix < 0x3e46a09e) {
      SC_S = x;
      SC_C = 1;
      return;
    }
    SC_S = kSin(x, 0, 0);
    SC_C = kCos(x, 0);
    return;
  }
  if (ix >= 0x7ff00000) {
    SC_S = SC_C = x - x;
    return;
  }
  if (!remPio2(x)) {
    SC_S = Math.sin(x);
    SC_C = Math.cos(x);
    return;
  }
  const s = kSin(RP_Y0, RP_Y1, 1);
  const c = kCos(RP_Y0, RP_Y1);
  switch (RP_N & 3) {
    case 0:
      SC_S = s;
      SC_C = c;
      break;
    case 1:
      SC_S = c;
      SC_C = -s;
      break;
    case 2:
      SC_S = -s;
      SC_C = -c;
      break;
    default:
      SC_S = -c;
      SC_C = s;
  }
}

function cos(x) {
  const ix = hiWord(x) & 0x7fffffff;
  if (ix <= 0x3fe921fb) {
    if (ix < 0x3e46a09e && Math.trunc(x) === 0) return 1;
    return kCos(x, 0);
  }
  if (ix >= 0x7ff00000) return x - x;
  if (!remPio2(x)) return Math.cos(x);
  switch (RP_N & 3) {
    case 0:
      return kCos(RP_Y0, RP_Y1);
    case 1:
      return -kSin(RP_Y0, RP_Y1, 1);
    case 2:
      return -kCos(RP_Y0, RP_Y1);
    default:
      return kSin(RP_Y0, RP_Y1, 1);
  }
}

/* ======================================================================== *
 *  dw303-osc: pitch CV, exponential VCO, Q8 square shaper                    *
 * ======================================================================== */
const PI = Math.PI;
const TAU = 2 * Math.PI;
const LN_2 = Math.LN2;
const SQRT_2 = Math.SQRT2;
const HARMONICS = 256;
const BOLTZMANN_OVER_Q = 8.617333262145e-5;

// Components::NOMINAL (schematic values with the upstream fitted tolerances).
const OSC = {
  slideResistance: 100000.0,
  slideCapacitance: 0.232e-6,
  referenceHz: 32.57717330330965,
  temperatureKelvin: 300.0,
  tuningOctaves: 1978.472 / 1200.0,
  tuningResistance: 44945.454,
  tuningTrackBow: 0.10249692235426172,
  tuningTrackSkew: -0.03827682943247928,
  tuningInputResistance: 100000.0,
  cvInputResistance: 27000.0,
  posistorResistance: 560.0,
  posistorTemperatureCoefficient: 1.0 / 300.0,
  widthResistance: 4700.0,
  timingCapacitance: 10e-9,
  sawLow: 5.2,
  sawHigh: 11.5,
  followerLoadResistance: 10000.0,
  followerIdssA: 0.6e-3,
  followerPinchOffV: 1.0,
  squareSupply: 12.0,
  squareReturn: 64.0 / 12.0,
  squareDcResistance: 102309.6,
  squareInputResistance: 10000.0,
  squareInputCapacitance: 9.282418e-9,
  squareCollectorResistance: 10000.0,
  squareEmitterResistance: 22770.5,
  squareEmitterCapacitance: 0.8372997e-6,
  transistorVbe: 0.5,
  transistorBeta: 428.5591,
  transistorVceSat: 0.04573268,
};

function cleanState(x) {
  return Math.abs(x) < 1e-24 ? 0 : x;
}

// Ideal calibrated sequencer DAC: one semitone is 1/12 V; lowest C = 1 V.
function cvForNote(note) {
  return (Math.min(note, 52) + 12) / 12.0;
}

class PitchCv {
  constructor() {
    this.voltage = 0;
    this.retention = exp(-1.0 / (48000.0 * OSC.slideResistance * OSC.slideCapacitance));
  }
  prepare(rate) {
    this.retention = exp(-1.0 / (rate * OSC.slideResistance * OSC.slideCapacitance));
  }
  reset() {
    this.voltage = 0;
  }
  tick(note, slide) {
    const target = cvForNote(note);
    this.voltage = slide ? cleanState(target + (this.voltage - target) * this.retention) : target;
    return this.voltage;
  }
}

// ln(x) for positive normal x (atanh series), as upstream junction_log.
function junctionLog(x) {
  const hi = hiWord(x);
  const lo = loWord(x);
  let exponent = ((hi >>> 20) & 0x7ff) - 1023;
  let mantissa = fromWords((hi & 0xfffff) | 0x3ff00000, lo);
  if (mantissa > SQRT_2) {
    mantissa *= 0.5;
    exponent += 1;
  }
  const z = (mantissa - 1.0) / (mantissa + 1.0);
  const z2 = z * z;
  const series =
    1.0 + z2 * (1.0 / 3.0 + z2 * (1.0 / 5.0 + z2 * (1.0 / 7.0 + z2 * (1.0 / 9.0 + z2 * (1.0 / 11.0 + z2 / 13.0)))));
  return exponent * LN_2 + 2.0 * z * series;
}

// Positive W(exp(t)): u + ln(u) = t, bounded Halley steps.
function junctionW(t) {
  if (t <= -30.0) return 0.0;
  let u = t > 1.0 ? t - junctionLog(t) : exp(t);
  for (let i = 0; i < 4; i++) {
    const f = u + junctionLog(u) - t;
    const next = u - (f * u * (u + 1.0)) / ((u + 1.0) * (u + 1.0) + 0.5 * f);
    if (next === u) break;
    u = next;
  }
  return u;
}

class SquareShaper {
  constructor() {
    const c = OSC;
    this.inputCap = 0;
    this.emitter = c.squareSupply;
    this.baseDcG = 1.0 / c.squareDcResistance;
    this.emitterG = 1.0 / c.squareEmitterResistance;
    this.collectorG = 1.0 / c.squareCollectorResistance;
    this.junctionVt = BOLTZMANN_OVER_Q * c.temperatureKelvin;
    this.setRate(48000.0);
  }
  setRate(rate) {
    const c = OSC;
    this.dtOverInputCap = 1.0 / (rate * c.squareInputCapacitance);
    this.baseAcG = 1.0 / (c.squareInputResistance + this.dtOverInputCap);
    this.emitterCapG = rate * c.squareEmitterCapacitance;
    const gb = this.baseDcG + this.baseAcG;
    const ge = this.emitterG + this.emitterCapG;
    const reference = 100e-6 / c.transistorBeta;
    const activeR = 1.0 / gb + (c.transistorBeta + 1.0) / ge;
    const saturatedR = 1.0 / gb + 1.0 / (ge + this.collectorG);
    this.activeCurrentScale = this.junctionVt / activeR;
    this.saturatedCurrentScale = this.junctionVt / saturatedR;
    this.inverseBaseG = 1.0 / gb;
    this.inverseEmitterG = 1.0 / ge;
    this.inverseSaturatedG = 1.0 / (ge + this.collectorG);
    this.inverseCollectorG = 1.0 / this.collectorG;
    this.inverseJunctionVt = 1.0 / this.junctionVt;
    this.inverseActiveScale = 1.0 / this.activeCurrentScale;
    this.saturationLimitGain = 1.0 / (c.transistorBeta / this.collectorG + (c.transistorBeta + 1.0) / ge);
    this.activeDriveOffset = log(reference / this.activeCurrentScale);
    this.saturatedDriveOffset = log(reference / this.saturatedCurrentScale);
  }
  prepare(rate) {
    this.setRate(rate);
  }
  reset() {
    this.inputCap = 0;
    this.emitter = OSC.squareSupply;
  }
  tick(saw) {
    const c = OSC;
    saw = clamp(fin(saw), -100.0, 100.0);
    const gb = this.baseDcG + this.baseAcG;
    const drive = gb * saw - this.baseAcG * this.inputCap;
    const supply = this.emitterG * c.squareSupply + this.emitterCapG * this.emitter;
    const offEmitter = supply * this.inverseEmitterG;
    const offBase = drive * this.inverseBaseG;
    const beta1 = c.transistorBeta + 1.0;
    const delta = (offEmitter - offBase - c.transistorVbe) * this.inverseJunctionVt;
    const activeDrive = delta + this.activeDriveOffset;
    const limit = (offEmitter - c.transistorVceSat - c.squareReturn) * this.saturationLimitGain;
    const limitU = limit * this.inverseActiveScale;
    const saturated = limit <= 0.0 || activeDrive > limitU + junctionLog(limitU);
    let ve;
    let vc;
    let base;
    if (saturated) {
      const satSupply = supply + this.collectorG * (c.squareReturn + c.transistorVceSat);
      const d2 = (satSupply * this.inverseSaturatedG - offBase - c.transistorVbe) * this.inverseJunctionVt;
      const ib = this.saturatedCurrentScale * junctionW(d2 + this.saturatedDriveOffset);
      ve = (satSupply - ib) * this.inverseSaturatedG;
      vc = fmax(ve - c.transistorVceSat, c.squareReturn);
      base = (drive + ib) * this.inverseBaseG;
    } else {
      const ib = this.activeCurrentScale * junctionW(activeDrive);
      ve = (supply - beta1 * ib) * this.inverseEmitterG;
      vc = c.squareReturn + c.transistorBeta * ib * this.inverseCollectorG;
      base = (drive + ib) * this.inverseBaseG;
    }
    this.inputCap = cleanState(this.inputCap + this.dtOverInputCap * this.baseAcG * (saw - base - this.inputCap));
    this.emitter = clamp(ve, 0.0, c.squareSupply);
    return clamp(vc, c.squareReturn, c.squareSupply);
  }
}

function harmonicsInBand(frequency, rate, edge, inclusive) {
  let count = Math.min(Math.max(Math.trunc((edge * rate) / frequency) || 0, 0), HARMONICS);
  const admits = (h) => {
    const ratio = (h * frequency) / rate;
    return inclusive ? ratio <= edge : ratio < edge;
  };
  for (let i = 0; i < 2; i++) {
    if (count > 0 && !admits(count)) count -= 1;
    else if (count < HARMONICS && admits(count + 1)) count += 1;
  }
  return count;
}

function cycleCharge() {
  return OSC.timingCapacitance * (OSC.sawHigh - OSC.sawLow);
}

// Q28 source-follower load line; the gate is the C33 voltage.
function followerVoltage(gate) {
  const c = OSC;
  const a = c.followerPinchOffV / Math.sqrt(c.followerLoadResistance * c.followerIdssA);
  const overdrive = gate + c.followerPinchOffV;
  if (overdrive > c.squareSupply) {
    const b = 2.0 * overdrive + a * a;
    const k = c.squareSupply * (2.0 * overdrive - c.squareSupply);
    return (2.0 * k) / (b + Math.sqrt(fmax(b * b - 4.0 * k, 0.0)));
  }
  const root = (2.0 * overdrive) / (Math.sqrt(a * a + 4.0 * overdrive) + a);
  return root * root;
}

class Vco {
  constructor() {
    const c = OSC;
    this.capGain = new Float64Array(HARMONICS);
    for (let i = 0; i < HARMONICS; i++) {
      this.capGain[i] = i < 224 ? 1.0 : 0.5 + 0.5 * cos((PI * (i + 1 - 224)) / 32.0);
    }
    this.phase = 0;
    this.phaseSine = 0;
    this.phaseCosine = 1;
    this.stepSine = 0;
    this.stepCosine = 1;
    this.phaseTicks = 0;
    this.stepReady = false;
    this.sampleRate = 48000.0;
    this.dc = 0;
    this.referenceFrequency = (c.referenceHz * cycleCharge()) / cycleCharge();
    this.bandLimit = null;
    this.cosine = new Float64Array(HARMONICS);
    this.sine = new Float64Array(HARMONICS);
    this.weightedCosine = new Float64Array(HARMONICS);
    this.weightedSine = new Float64Array(HARMONICS);
    this.activeHarmonics = 0;
    this.passHarmonics = 0;
    this.cachedFrequency = NaN;
    this.cachedCv = NaN;
    this.cachedTuning = NaN;
    this.cachedRequested = 0;
    this.square = new SquareShaper();
    this.outSaw = 0;
    this.outSquare = 0;
    // Reset spectrum: exact linear ramp plus the projected JFET-follower residual.
    const high = followerVoltage(c.sawHigh);
    const low = followerVoltage(c.sawLow);
    this.dc = 0.5 * (high + low);
    for (let h = 1; h <= HARMONICS; h++) this.sine[h - 1] = (high - low) / (PI * h);
    const POINTS = 1024;
    for (let i = 0; i < POINTS; i++) {
      const phase = (i + 0.5) / POINTS;
      const gate = c.sawHigh - (c.sawHigh - c.sawLow) * phase;
      const linear = high - (high - low) * phase;
      const residual = (followerVoltage(gate) - linear) / POINTS;
      this.dc += residual;
      sincos(TAU * phase);
      const si = SC_S;
      const co = SC_C;
      let hs = si;
      let hc = co;
      for (let h = 0; h < HARMONICS; h++) {
        this.cosine[h] += 2.0 * residual * hc;
        this.sine[h] += 2.0 * residual * hs;
        const next = hc * co - hs * si;
        hs = hs * co + hc * si;
        hc = next;
      }
    }
  }
  prepare(rate) {
    this.square.prepare(rate);
    this.sampleRate = rate;
    this.cachedFrequency = NaN;
  }
  reset() {
    this.phase = 0;
    this.phaseTicks = 0;
    this.square.reset();
  }
  frequencyHz(cv, tuning) {
    const c = OSC;
    cv = finite(cv) ? clamp(cv, -16.0, 16.0) : 0.0;
    tuning = finite(tuning) ? clamp(tuning, 0.0, 1.0) : 0.0;
    const n = OSC;
    const nominalVt = BOLTZMANN_OVER_Q * n.temperatureKelvin;
    const vt = BOLTZMANN_OVER_Q * c.temperatureKelvin;
    const target = nominalVt * LN_2;
    const nominalRcv = (1.0 / target - 1.0) / (1.0 / n.posistorResistance + 1.0 / n.tuningInputResistance);
    const widthRotation = clamp((nominalRcv - n.cvInputResistance) / n.widthResistance, 0.0, 1.0);
    const rcv = c.cvInputResistance + widthRotation * c.widthResistance;
    const ptc =
      c.posistorResistance * (1.0 + c.posistorTemperatureCoefficient * (c.temperatureKelvin - n.temperatureKelvin));
    const cvGain = 1.0 / (1.0 + rcv / ptc + rcv / c.tuningInputResistance);
    const load = c.tuningInputResistance;
    const tuneGain = (cvGain * rcv) / load;
    const nominalTuneGain = (target * nominalRcv) / n.tuningInputResistance;
    const rail = (target * c.tuningOctaves) / nominalTuneGain;
    const u = 2.0 * tuning - 1.0;
    const fraction = tuning + tuning * (1.0 - tuning) * u * (c.tuningTrackBow + c.tuningTrackSkew * u);
    const sourceR = c.tuningResistance * fraction * (1.0 - fraction);
    const centreR = c.tuningResistance * 0.25;
    const wiperVoltage = (rail * fraction * load + (64.0 / 12.0) * sourceR) / (load + sourceR);
    const centreVoltage = (rail * 0.5 * load + (64.0 / 12.0) * centreR) / (load + centreR);
    const deltaVbe = cvGain * (cv - 1.0) + tuneGain * (wiperVoltage - centreVoltage);
    return this.referenceFrequency * exp(clamp(deltaVbe / vt, -80.0, 80.0));
  }
  setBandLimit(hz) {
    const bandLimit = hz !== null && finite(hz) && hz > 0.0 ? hz : null;
    if (!Object.is(this.bandLimit, bandLimit)) {
      this.cachedFrequency = NaN;
      this.bandLimit = bandLimit;
    }
  }
  // Sets this.outSaw and this.outSquare (WAVEFORM switch node voltages).
  tick(cv, tuning) {
    cv = fin(cv);
    tuning = fin(tuning);
    if (!Object.is(cv, this.cachedCv) || !Object.is(tuning, this.cachedTuning)) {
      this.cachedRequested = this.frequencyHz(cv, tuning);
      this.cachedCv = cv;
      this.cachedTuning = tuning;
    }
    const requested = this.cachedRequested;
    const rate = this.sampleRate;
    const frequency = fmin(requested, 0.45 * rate);
    const sameFrequency = Object.is(frequency, this.cachedFrequency);
    if (!sameFrequency) {
      this.phaseTicks = 0;
      this.stepReady = false;
    }
    let si;
    let co;
    if (this.phaseTicks === 0) {
      sincos(TAU * this.phase);
      si = SC_S;
      co = SC_C;
    } else {
      if (!this.stepReady) {
        sincos(TAU * (frequency / rate));
        this.stepSine = SC_S;
        this.stepCosine = SC_C;
        this.stepReady = true;
      }
      si = this.phaseSine * this.stepCosine + this.phaseCosine * this.stepSine;
      co = this.phaseCosine * this.stepCosine - this.phaseSine * this.stepSine;
    }
    this.phaseSine = si;
    this.phaseCosine = co;
    this.phaseTicks = (this.phaseTicks + 1) & 63;
    let hc = co;
    let hs = si;
    let saw = this.dc;
    const wc = this.weightedCosine;
    const ws = this.weightedSine;
    if (!sameFrequency) {
      let pass;
      let stop;
      if (this.bandLimit !== null) {
        pass = fmin(this.bandLimit / rate, 0.4);
        stop = fmin(pass * 1.2, 0.48);
      } else {
        pass = 0.4;
        stop = 0.48;
      }
      const passCount = harmonicsInBand(frequency, rate, pass, true);
      const activeCount = harmonicsInBand(frequency, rate, stop, false);
      if (passCount > this.passHarmonics) {
        for (let i = this.passHarmonics; i < passCount; i++) {
          wc[i] = this.capGain[i] * this.cosine[i];
          ws[i] = this.capGain[i] * this.sine[i];
        }
      }
      for (let i = passCount; i < activeCount; i++) {
        const ratio = ((i + 1) * frequency) / rate;
        const rateGain = 0.5 + 0.5 * cos((PI * (ratio - pass)) / (stop - pass));
        const gain = rateGain * this.capGain[i];
        wc[i] = gain * this.cosine[i];
        ws[i] = gain * this.sine[i];
      }
      this.passHarmonics = passCount;
      this.activeHarmonics = activeCount;
      this.cachedFrequency = frequency;
    }
    // Four interleaved harmonic chains, in the upstream summation order.
    const count = this.activeHarmonics;
    const chunks = count >> 2;
    const c0 = hc;
    const s0 = hs;
    let next = hc * co - hs * si;
    hs = hs * co + hc * si;
    hc = next;
    const c1 = hc;
    const s1 = hs;
    next = hc * co - hs * si;
    hs = hs * co + hc * si;
    hc = next;
    const c2 = hc;
    const s2 = hs;
    next = hc * co - hs * si;
    hs = hs * co + hc * si;
    hc = next;
    const c3 = hc;
    const s3 = hs;
    let cos0 = c0;
    let cos1 = c1;
    let cos2 = c2;
    let cos3 = c3;
    let sin0 = s0;
    let sin1 = s1;
    let sin2 = s2;
    let sin3 = s3;
    const stepC = c3;
    const stepS = s3;
    let sum0 = 0;
    let sum1 = 0;
    let sum2 = 0;
    let sum3 = 0;
    let i = 0;
    for (let k = 0; k < chunks; k++, i += 4) {
      sum0 = sum0 + (wc[i] * cos0 + ws[i] * sin0);
      sum1 = sum1 + (wc[i + 1] * cos1 + ws[i + 1] * sin1);
      sum2 = sum2 + (wc[i + 2] * cos2 + ws[i + 2] * sin2);
      sum3 = sum3 + (wc[i + 3] * cos3 + ws[i + 3] * sin3);
      const n0 = cos0 * stepC - sin0 * stepS;
      const n1 = cos1 * stepC - sin1 * stepS;
      const n2 = cos2 * stepC - sin2 * stepS;
      const n3 = cos3 * stepC - sin3 * stepS;
      sin0 = sin0 * stepC + cos0 * stepS;
      sin1 = sin1 * stepC + cos1 * stepS;
      sin2 = sin2 * stepC + cos2 * stepS;
      sin3 = sin3 * stepC + cos3 * stepS;
      cos0 = n0;
      cos1 = n1;
      cos2 = n2;
      cos3 = n3;
    }
    const tail = count & 3;
    if (tail > 0) sum0 += wc[i] * cos0 + ws[i] * sin0;
    if (tail > 1) sum1 += wc[i + 1] * cos1 + ws[i + 1] * sin1;
    if (tail > 2) sum2 += wc[i + 2] * cos2 + ws[i + 2] * sin2;
    saw += sum0;
    saw += sum1;
    saw += sum2;
    saw += sum3;
    this.phase += frequency / rate;
    if (this.phase >= 1.0) this.phase -= 1.0;
    this.outSaw = saw;
    this.outSquare = this.square.tick(saw);
  }
}

/* ======================================================================== *
 *  dw303-vcf: differential diode ladder, implicit trapezoidal integration   *
 * ======================================================================== */
const QUALITY_FULL = 1;
const QUALITY_ECONOMY = 0;
const VCF = {
  ladderCapacitance: [19.8e-9, 30.8e-9, 30.8e-9, 34.1e-9],
  c17: 1e-6,
  outputCapacitance: [0.085e-6, 0.085e-6],
  couplingCapacitance: [1e-6, 1e-6, 1e-6],
  inputResistance: [220000.0, 2200.0],
  outputBiasResistance: [100000.0, 100000.0],
  feedbackResistance: [2200.0, 100000.0, 10000.0, 2200.0],
  resonanceResistance: 50000.0,
  amplifierResistance: [10000.0, 10000.0, 10000.0, 2200.0, 2200.0],
  biasSupply: 5.333,
  thermalVoltage: 0.02585,
  vbe: 0.6038102277086952,
  outputBeta: 330.0,
  inputBeta: 200.0,
  followerResistance: [10000.0, 100000.0],
  followerBeta: 200.0,
  followerVbe: 0.65,
  outputGainCorrection: 9.0,
  outputCouplingScale: 1.0,
};
const N = 10;
const MAX_ITERATIONS = 8;
const TOLERANCE = 1e-13;
const RELATIVE_TOLERANCE = 4e-8;

function residualTolerance(x) {
  let scale = 0.0;
  for (let i = 0; i < 4; i++) scale = fmax(scale, Math.abs(x[i]));
  return TOLERANCE + RELATIVE_TOLERANCE * (finite(scale) ? scale : 0.0);
}
function maxAbs(x) {
  let a = 0.0;
  for (let i = 0; i < N; i++) {
    const b = x[i];
    a = finite(b) ? fmax(a, Math.abs(b)) : Infinity;
  }
  return a;
}
function flush30(v) {
  return Math.abs(v) < 1e-30 ? 0.0 : v;
}

// Matched-pair tanh and its derivative; results in JV/JD.
let JV = 0;
let JD = 0;
function junction(x) {
  const a = Math.abs(x);
  if (a < 1e-4) {
    const square = x * x;
    JV = x * (1.0 - square / 3.0);
    JD = 1.0 - square;
  } else if (a < 0.1) {
    const z = x * x;
    const value =
      x *
      (1.0 +
        z *
          (-1.0 / 3.0 +
            z * (2.0 / 15.0 + z * (-17.0 / 315.0 + z * (62.0 / 2835.0 + z * (-1382.0 / 155925.0 + z * (21844.0 / 6081075.0)))))));
    JV = value;
    JD = (1.0 - value) * (1.0 + value);
  } else if (a <= 1.0) {
    const z = x * x;
    const numerator = 654729075.0 + z * (91891800.0 + z * (2837835.0 + z * (25740.0 + z * 55.0)));
    const denominator = 654729075.0 + z * (310134825.0 + z * (18918900.0 + z * (315315.0 + z * (1485.0 + z))));
    const value = x * (numerator / denominator);
    JV = value;
    JD = (1.0 - value) * (1.0 + value);
  } else {
    const e = exp(-2.0 * a);
    const inverse = 1.0 / (1.0 + e);
    const v = (1.0 - e) * inverse;
    JV = x < 0 ? -v : v;
    JD = 4.0 * e * inverse * inverse;
  }
}

// t = tanh(x - a t); results in JV (value) and JD (derivative).
function degeneratedJunction(x, a) {
  let intrinsic = x / (1.0 + a);
  junction(intrinsic);
  let value = JV;
  let derivative = JD;
  for (let i = 0; i < 5; i++) {
    const correction = (intrinsic + a * value - x) / (1.0 + a * derivative);
    if (Math.abs(correction) < 2e-16 * (1.0 + Math.abs(intrinsic))) break;
    intrinsic -= correction;
    const step = -correction;
    let delta;
    if (Math.abs(step) < 0.03) {
      const square = step * step;
      delta = step * (1.0 + square * (-1.0 / 3.0 + square * (2.0 / 15.0 + square * (-17.0 / 315.0 + square * (62.0 / 2835.0)))));
    } else {
      junction(step);
      delta = JV;
    }
    value = clamp((value + delta) / (1.0 + value * delta), -1.0, 1.0);
    derivative = (1.0 - value) * (1.0 + value);
  }
  JV = value;
  JD = derivative / (1.0 + a * derivative);
}

class Vcf {
  constructor() {
    const c = VCF;
    const ar = c.amplifierResistance;
    const tail = fmax(((c.biasSupply * ar[2]) / (ar[0] + ar[1] + ar[2]) - c.vbe) / ar[3], 0.0);
    const alpha = c.outputBeta / (c.outputBeta + 1.0);
    const collectorCurrent = 0.5 * tail * alpha;
    const fr = c.followerResistance;
    const fb = c.feedbackResistance;
    const ir = c.inputResistance;
    const followerEmitterResistance =
      (c.thermalVoltage * (fr[0] + (fr[1] + fb[1]) / (c.followerBeta + 1.0))) / fmax(c.biasSupply - c.followerVbe, 0.1);
    const ge = 1.0 / fr[0];
    const gb = 1.0 / fb[1];
    const inverseBeta = 1.0 / (c.followerBeta + 1.0);
    const emitterGain = 1.0 + followerEmitterResistance * ge;
    this.quality = QUALITY_FULL;
    this.halfStep = 0.5 / 192000.0;
    this.x = new Float64Array(N);
    this.history = new Float64Array(N);
    this.prev0 = new Float64Array(N);
    this.prev1 = new Float64Array(N);
    this.prev2 = new Float64Array(N);
    this.previousControl0 = 0;
    this.previousControl1 = 0;
    this.samples = 0;
    this.nonConvergence = 0;
    this.inverseScale = 1.0 / (2.0 * c.thermalVoltage);
    this.inputAlpha = c.inputBeta / (c.inputBeta + 1.0);
    this.inputBaseDrop = ((ir[0] * ir[1]) / (ir[0] + ir[1]) + (fb[2] * fb[3]) / (fb[2] + fb[3])) / c.inputBeta;
    this.inputBaseRate = ir[1] / ((ir[0] + ir[1]) * c.inputBeta * c.c17);
    this.followerEmitterResistance = followerEmitterResistance;
    this.fc0 = emitterGain;
    this.fc1 = emitterGain * gb + ge * inverseBeta;
    this.fc2 = followerEmitterResistance;
    this.fc3 = followerEmitterResistance * gb + inverseBeta;
    this.followerGe = ge;
    this.followerGb = gb;
    this.followerInverseBeta = inverseBeta;
    this.feedbackConductance = 1.0 / (fb[2] + fb[3]);
    this.inverseInputBeta = 1.0 / c.inputBeta;
    this.inverseCapacitance = Float64Array.from(c.ladderCapacitance, (v) => 1.0 / v);
    this.inverseCoupling = Float64Array.from(c.couplingCapacitance, (v) => 1.0 / v);
    this.resonanceConductance = 1.0 / c.resonanceResistance;
    this.inputRate = 1.0 / ((ir[0] + ir[1]) * c.c17);
    this.inputGain = ir[1] / (ir[0] + ir[1]);
    this.gr = 1.0 / c.outputBiasResistance[0];
    this.gl = 1.0 / c.outputBiasResistance[1];
    this.cr = 1.0 / (c.outputCapacitance[0] * c.outputCouplingScale);
    this.cl = 1.0 / (c.outputCapacitance[1] * c.outputCouplingScale);
    this.baseOutputRatio = 1.0 / (c.outputBeta * c.outputGainCorrection * ar[4]);
    this.feedbackGain = fb[3] / (fb[2] + fb[3]);
    this.amplifierSwing = c.outputGainCorrection * collectorCurrent * ar[4];
    // Scratch buffers (the Rust version uses stack arrays).
    this.evalA = { r: new Float64Array(N), j: new Float64Array(N * N), f: new Float64Array(N), out: 0, hasJ: false };
    this.evalB = { r: new Float64Array(N), j: new Float64Array(N * N), f: new Float64Array(N), out: 0, hasJ: false };
    this.xw = new Float64Array(N);
    this.candidate = new Float64Array(N);
    this.prediction = new Float64Array(N);
    this.delta = new Float64Array(N);
    this.edge = new Float64Array(4);
    this.edgeD = new Float64Array(4);
    this.outD = new Float64Array(N);
    this.ezd = new Float64Array(N);
    this.injd = new Float64Array(N);
    this.rhs = new Float64Array(N);
    this.gain = new Float64Array(N);
    this.block = new Float64Array(24);
    this.sa = new Float64Array(N * N);
    this.sb = new Float64Array(N);
    this.flowF = new Float64Array(N);
    this.flowJ = new Float64Array(N * N);
    this.output = 0;
    this.resonanceTap = 0;
  }
  prepare(rate) {
    this.halfStep = 0.5 / rate;
    this.reset();
  }
  reset() {
    this.x.fill(0);
    this.history.fill(0);
    this.prev0.fill(0);
    this.prev1.fill(0);
    this.prev2.fill(0);
    this.previousControl0 = 0;
    this.previousControl1 = 0;
    this.samples = 0;
    this.nonConvergence = 0;
  }
  setQuality(q) {
    this.quality = q;
  }

  // Physical flow f(x) and (unless converged and skip) its Jacobian.
  // Writes f into fOut, J (row-major) into jOut; returns hasJ; output in this.flowOut.
  flow(x, input, current, feedback, skip, fOut, jOut) {
    const inverseScale = this.inverseScale;
    const halfCurrent = 0.5 * current * this.inputAlpha;
    const currentOverScale = halfCurrent * inverseScale;
    junction((x[3] + x[5] - x[6]) * inverseScale);
    const amp = this.amplifierSwing * JV;
    const ampD = this.amplifierSwing * inverseScale * JD;
    const out = amp - x[7];
    const rt = VCF.resonanceResistance * feedback * (1.0 - feedback);
    const series = rt + VCF.feedbackResistance[0];
    const ge = this.followerGe;
    const gb = this.followerGb;
    const inverseBeta = this.followerInverseBeta;
    const re = this.followerEmitterResistance;
    const g23 = this.feedbackConductance;
    const a = this.fc0 + series * this.fc1;
    const b = this.fc2 + series * this.fc3;
    const inverse = 1.0 / (a + b * g23);
    const emitterZero = (feedback * out - x[8] + b * x[9] * g23) * inverse;
    const emitterInjection = b * this.feedbackGain * this.inverseInputBeta * inverse;
    const u = this.inputGain * (input - x[4]) - this.feedbackGain * (emitterZero - x[9]);
    const drop = this.inputBaseDrop + this.feedbackGain * emitterInjection;
    degeneratedJunction(u * inverseScale, currentOverScale * drop);
    const injection = halfCurrent * JV;
    const injectionD = currentOverScale * JD;
    const emitter = emitterZero + emitterInjection * injection;
    const fb23 = (emitter - x[9]) * g23 - this.feedbackGain * injection * this.inverseInputBeta;
    const emitterCurrent = emitter * ge + fb23;
    const baseVoltage = emitter + re * emitterCurrent;
    const fbI = baseVoltage * gb + emitterCurrent * inverseBeta;
    const edge = this.edge;
    const edgeD = this.edgeD;
    const full = this.quality === QUALITY_FULL;
    for (let i = 0; i < 4; i++) {
      const voltage = x[i] - (i === 3 ? 0.0 : x[i + 1]);
      if (full) {
        junction(voltage * inverseScale);
      } else {
        JV = voltage * inverseScale;
        JD = 1.0;
      }
      edge[i] = halfCurrent * JV;
      edgeD[i] = currentOverScale * JD;
    }
    const f = fOut;
    const ic = this.inverseCapacitance;
    for (let i = 0; i < 4; i++) f[i] = ((i === 0 ? injection : edge[i - 1]) - edge[i]) * ic[i];
    const br = -0.5 * x[3] - x[5];
    const bl = 0.5 * x[3] - x[6];
    const gr = this.gr;
    const gl = this.gl;
    const base = amp * this.baseOutputRatio;
    const baseD = ampD * this.baseOutputRatio;
    const ir = gr * br - base;
    const il = gl * bl + base;
    const ic3 = ic[3];
    f[3] -= 0.5 * (il - ir) * ic3;
    f[4] = (input - x[4]) * this.inputRate + this.inputBaseRate * injection;
    const cr = this.cr;
    const cl = this.cl;
    f[5] = ir * cr;
    f[6] = il * cl;
    const icc = this.inverseCoupling;
    f[7] = (out * this.resonanceConductance + feedback * fbI) * icc[0];
    f[8] = fbI * icc[1];
    f[9] = fb23 * icc[2];
    this.flowOut = out;
    if (skip) {
      const h = this.history;
      const hs = this.halfStep;
      let m = 0.0;
      for (let i = 0; i < N; i++) {
        const v = x[i] - h[i] - hs * f[i];
        m = finite(v) ? fmax(m, Math.abs(v)) : Infinity;
      }
      if (m <= residualTolerance(x)) return false;
    }
    const outD = this.outD;
    outD.fill(0);
    outD[3] = ampD;
    outD[5] = ampD;
    outD[6] = -ampD;
    outD[7] = -1.0;
    const ezd = this.ezd;
    for (let i = 0; i < N; i++) {
      ezd[i] = (feedback * outD[i] - (i === 8 ? 1.0 : 0.0) + (i === 9 ? b * g23 : 0.0)) * inverse;
    }
    const j = jOut;
    j.fill(0);
    for (let i = 0; i < 4; i++) {
      const invC = ic[i];
      j[i * N + i] = -edgeD[i] * invC;
      if (i > 0) {
        j[i * N + i - 1] = edgeD[i - 1] * invC;
        j[i * N + i] -= edgeD[i - 1] * invC;
      }
      if (i < 3) j[i * N + i + 1] = edgeD[i] * invC;
    }
    const injd = this.injd;
    const fg = this.feedbackGain;
    for (let col = 0; col < N; col++) {
      const du = -fg * ezd[col] - (col === 4 ? this.inputGain : 0.0) + (col === 9 ? fg : 0.0);
      injd[col] = injectionD * du;
      j[col] += injd[col] * ic[0];
    }
    j[3 * N + 3] -= (0.25 * (gl + gr) + baseD) * ic3;
    j[3 * N + 5] -= (0.5 * gr + baseD) * ic3;
    j[3 * N + 6] += (0.5 * gl + baseD) * ic3;
    j[4 * N + 4] = -this.inputRate;
    j[5 * N + 3] = (-0.5 * gr - baseD) * cr;
    j[5 * N + 5] = (-gr - baseD) * cr;
    j[5 * N + 6] = baseD * cr;
    j[6 * N + 3] = (0.5 * gl + baseD) * cl;
    j[6 * N + 5] = baseD * cl;
    j[6 * N + 6] = (-gl - baseD) * cl;
    for (let col = 0; col < N; col++) {
      const emitterD = ezd[col] + emitterInjection * injd[col];
      const fb23D = (emitterD - (col === 9 ? 1.0 : 0.0)) * g23 - fg * injd[col] * this.inverseInputBeta;
      const emitterCurrentD = emitterD * ge + fb23D;
      const fiD = (emitterD + re * emitterCurrentD) * gb + emitterCurrentD * inverseBeta;
      j[4 * N + col] += this.inputBaseRate * injd[col];
      j[7 * N + col] = (outD[col] * this.resonanceConductance + feedback * fiD) * icc[0];
      j[8 * N + col] = fiD * icc[1];
      j[9 * N + col] = fb23D * icc[2];
    }
    return true;
  }

  residual(x, input, current, feedback, e) {
    const hasJ = this.flow(x, input, current, feedback, true, e.f, e.j);
    e.out = this.flowOut;
    e.hasJ = hasJ;
    const h = this.history;
    const hs = this.halfStep;
    for (let i = 0; i < N; i++) e.r[i] = x[i] - h[i] - hs * e.f[i];
    if (hasJ) {
      const j = e.j;
      const m = -hs;
      for (let i = 0; i < N; i++) {
        const row = i * N;
        for (let k = 0; k < N; k++) j[row + k] *= m;
        j[row + i] += 1.0;
      }
    }
  }

  // Sets this.output and this.resonanceTap.
  tick(input, ladderCurrent, resonance) {
    input = clamp(fin(input), -12.0, 12.0);
    const current = clamp(fin(ladderCurrent), 0.0, 1e-3);
    const feedback = clamp(fin(resonance), 0.0, 1.0);
    const sx = this.x;
    const p0 = this.prev0;
    const p1 = this.prev1;
    const p2 = this.prev2;
    const prediction = this.prediction;
    if (
      this.samples >= 4 &&
      Math.abs(current - this.previousControl0) <= 0.05 * fmax(current, this.previousControl0) &&
      Math.abs(feedback - this.previousControl1) <= 0.02
    ) {
      for (let i = 0; i < N; i++) prediction[i] = 4.0 * sx[i] - 6.0 * p0[i] + 4.0 * p1[i] - p2[i];
    } else {
      const h = this.history;
      for (let i = 0; i < N; i++) prediction[i] = 2.0 * h[i] - sx[i];
    }
    let stepMax = 0.0;
    for (let i = 0; i < N; i++) {
      const v = prediction[i] - sx[i];
      stepMax = finite(v) ? fmax(stepMax, Math.abs(v)) : Infinity;
    }
    const x = this.xw;
    if (stepMax <= 0.01) x.set(prediction);
    else x.set(sx);
    let converged = false;
    let evaluation = this.evalA;
    let spare = this.evalB;
    this.residual(x, input, current, feedback, evaluation);
    const candidate = this.candidate;
    const delta = this.delta;
    for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration++) {
      const norm = maxAbs(evaluation.r);
      if (norm <= residualTolerance(x)) {
        converged = true;
        break;
      }
      if (!evaluation.hasJ) break;
      if (!this.solveLadder(evaluation.j, evaluation.r, delta)) break;
      let damping = 1.0;
      for (let t = 0; t < 8; t++) {
        for (let i = 0; i < N; i++) candidate[i] = x[i] - damping * delta[i];
        this.residual(candidate, input, current, feedback, spare);
        if (maxAbs(spare.r) < norm) {
          const tmp = evaluation;
          evaluation = spare;
          spare = tmp;
          x.set(candidate);
          break;
        }
        damping *= 0.5;
      }
    }
    if (!converged) converged = maxAbs(evaluation.r) <= residualTolerance(x);
    let output;
    let i8;
    if (converged) {
      p2.set(p1);
      p1.set(p0);
      p0.set(sx);
      let same = true;
      for (let i = 0; i < N; i++) {
        const v = flush30(x[i]);
        sx[i] = v;
        if (!(v === x[i])) same = false;
      }
      let f;
      if (same) {
        f = evaluation.f;
        output = evaluation.out;
      } else {
        this.flow(sx, input, current, feedback, true, this.flowF, this.flowJ);
        f = this.flowF;
        output = this.flowOut;
      }
      i8 = f[8] * VCF.couplingCapacitance[1];
      const h = this.history;
      const hs = this.halfStep;
      for (let i = 0; i < N; i++) h[i] = flush30(sx[i] + hs * f[i]);
    } else {
      this.nonConvergence++;
      this.flow(sx, input, current, feedback, true, this.flowF, this.flowJ);
      output = this.flowOut;
      i8 = this.flowF[8] * VCF.couplingCapacitance[1];
    }
    this.previousControl0 = current;
    this.previousControl1 = feedback;
    this.samples++;
    const rt = VCF.resonanceResistance * feedback * (1.0 - feedback);
    this.output = output;
    this.resonanceTap = feedback * output - rt * i8;
  }

  // Schur-reduced solve of J * delta = r (upstream solve_ladder).
  solveLadder(a, b, out) {
    const rhs = this.rhs;
    const gain = this.gain;
    rhs.fill(0);
    gain.fill(0);
    const a55 = a[55];
    const a56 = a[56];
    const a65 = a[65];
    const a66 = a[66];
    const detBase = a55 * a66 - a56 * a65;
    const inverseBase = 1.0 / detBase;
    rhs[5] = (b[5] * a66 - a56 * b[6]) * inverseBase;
    rhs[6] = (a55 * b[6] - a65 * b[5]) * inverseBase;
    gain[5] = (a[53] * a66 - a56 * a[63]) * inverseBase;
    gain[6] = (a55 * a[63] - a65 * a[53]) * inverseBase;
    const states = STATES;
    const block = this.block; // 4 x 6
    for (let row = 0; row < 4; row++) {
      const i = states[row];
      for (let col = 0; col < 4; col++) block[row * 6 + col] = a[i * N + states[col]];
      block[row * 6 + 4] = b[i] - a[i * N + 5] * rhs[5] - a[i * N + 6] * rhs[6];
      block[row * 6 + 5] = a[i * N + 3] - a[i * N + 5] * gain[5] - a[i * N + 6] * gain[6];
    }
    for (let k = 0; k < 4; k++) {
      let pivot = k;
      for (let i = k + 1; i < 4; i++) {
        if (Math.abs(block[i * 6 + k]) > Math.abs(block[pivot * 6 + k])) pivot = i;
      }
      const pv = block[pivot * 6 + k];
      if (!finite(pv) || Math.abs(pv) < 1e-20) return this.solve(a, b, out);
      if (pivot !== k) {
        for (let col = 0; col < 6; col++) {
          const t = block[k * 6 + col];
          block[k * 6 + col] = block[pivot * 6 + col];
          block[pivot * 6 + col] = t;
        }
      }
      for (let i = k + 1; i < 4; i++) {
        const ratio = block[i * 6 + k] / block[k * 6 + k];
        for (let col = k + 1; col < 6; col++) block[i * 6 + col] -= ratio * block[k * 6 + col];
      }
    }
    for (let row = 3; row >= 0; row--) {
      let r = block[row * 6 + 4];
      let g = block[row * 6 + 5];
      for (let col = row + 1; col < 4; col++) {
        r -= block[row * 6 + col] * rhs[states[col]];
        g -= block[row * 6 + col] * gain[states[col]];
      }
      rhs[states[row]] = r / block[row * 6 + row];
      gain[states[row]] = g / block[row * 6 + row];
    }
    let r0 = b[0];
    let corner = a[3];
    let r3 = b[3];
    let d3 = a[33];
    for (let i = 4; i < N; i++) {
      r0 -= a[i] * rhs[i];
      corner -= a[i] * gain[i];
      r3 -= a[30 + i] * rhs[i];
      d3 -= a[30 + i] * gain[i];
    }
    const inv0 = 1.0 / a[0];
    const t1 = a[10] * inv0;
    const d1 = a[11] - t1 * a[1];
    const c1 = a[13] - t1 * corner;
    const r1 = b[1] - t1 * r0;
    const inv1 = 1.0 / d1;
    const t2 = a[21] * inv1;
    const d2 = a[22] - t2 * a[12];
    const c2 = a[23] - t2 * c1;
    const r2 = b[2] - t2 * r1;
    const inv2 = 1.0 / d2;
    const t3 = a[32] * inv2;
    d3 = d3 - t3 * c2;
    const checks = [a[0], d1, d2, d3, detBase];
    for (let i = 0; i < 5; i++) {
      const v = checks[i];
      if (!finite(v) || Math.abs(v) < 1e-20) return this.solve(a, b, out);
    }
    out[3] = (r3 - t3 * r2) / d3;
    out[2] = (r2 - c2 * out[3]) * inv2;
    out[1] = (r1 - a[12] * out[2] - c1 * out[3]) * inv1;
    out[0] = (r0 - a[1] * out[1] - corner * out[3]) * inv0;
    for (let i = 4; i < N; i++) out[i] = rhs[i] - gain[i] * out[3];
    for (let i = 0; i < N; i++) if (!finite(out[i])) return this.solve(a, b, out);
    return true;
  }

  // Partial-pivot Gaussian elimination fallback (upstream solve).
  solve(aIn, bIn, out) {
    const a = this.sa;
    const b = this.sb;
    a.set(aIn);
    b.set(bIn);
    for (let k = 0; k < N; k++) {
      let pivot = k;
      for (let i = k + 1; i < N; i++) if (Math.abs(a[i * N + k]) > Math.abs(a[pivot * N + k])) pivot = i;
      const pv = a[pivot * N + k];
      if (!finite(pv) || Math.abs(pv) < 1e-20) return false;
      if (pivot !== k) {
        for (let col = 0; col < N; col++) {
          const t = a[k * N + col];
          a[k * N + col] = a[pivot * N + col];
          a[pivot * N + col] = t;
        }
        const t = b[k];
        b[k] = b[pivot];
        b[pivot] = t;
      }
      for (let i = k + 1; i < N; i++) {
        const ratio = a[i * N + k] / a[k * N + k];
        for (let col = k + 1; col < N; col++) a[i * N + col] -= ratio * a[k * N + col];
        b[i] -= ratio * b[k];
      }
    }
    out.fill(0);
    for (let i = N - 1; i >= 0; i--) {
      let value = b[i];
      for (let col = i + 1; col < N; col++) value -= a[i * N + col] * out[col];
      out[i] = value / a[i * N + i];
      if (!finite(out[i])) return false;
    }
    return true;
  }
}
const STATES = [4, 7, 8, 9];

/* ======================================================================== *
 *  dw303-env: trigger, MEG, accent, sweep, filter control, VEG, VCA, output *
 * ======================================================================== */
const ENV = {
  supply: 12.0,
  reference: 5.333,
  r148: 10e3,
  r149: 10e3,
  c54: 47e-9,
  r152: 100.0,
  c62: 0.95e-6,
  megDischargeDrop: 0.45,
  r138: 71.4e3,
  vr6: 0.8e6,
  vr7: 50e3,
  r46: 47e3,
  vr4b: 50e3,
  c13: 0.8e-6,
  r72: 100e3,
  r71: 2.2e3,
  q9Divider: 10e3,
  vr3: 50e3,
  r47: 10e3,
  r73: 100e3,
  tm3: 470e3,
  vr5: 50e3,
  r61: 9.5e3,
  r63: 220e3,
  r69: 2.2e3,
  r142: 10.5e3,
  r143: 9.5e3,
  r145: 10e3,
  c72: 11e-6,
  q36ReferenceCurrent: 1.9e-3,
  q36Vbe: 0.5,
  r123: 1.5e6,
  c42: 1.05e-6,
  r130: 100.0,
  r132: 100.0,
  r134: 22e3,
  c41: 100e-9,
  r131: 220e3,
  r133: 2.2e3,
  r119: 49.35e3,
  r120: 23.1e3,
  c36: 33e-9,
  r121: 220e3,
  r122: 95e3,
  r124: 2.2e3,
  c21: 10e-9,
  c22Vca: 10e-9,
  r127: 47e3,
  r129: 22e3,
  r128: 220e3,
  c38: 0.8e-6,
  vr8: 50e3,
  r153: 100e3,
  r155: 47e3,
  r156: 100e3,
  c59: 0.8e-6,
  c58: 1e-6,
  c56: 0.8e-6,
  r161: 1e3,
  r165: 100e3,
  diodeDrop: 0.6,
  vbe: 0.65,
  saturation: 0.2,
  beta: 200.0,
  thermalVoltage: 0.0259,
  expoIsRatio: 3.074323408395499,
  otaControlVoltage: 0.65,
  q31Beta: 200.0,
  q31ReferenceCurrent: 47e-6,
  otaMirrorRatio: 1.0,
  vr3Taper: [0.0, 0.016988877, 0.048210059, 0.078453452, 0.100557131, 0.124966812, 0.1415, 0.29283101, 0.621164626, 0.978428507, 1.0],
  vr5Taper: [0.0, 0.00689807, 0.01760141, 0.03420803, 0.05967361, 0.1, 0.16180566, 0.36, 0.65, 0.92, 1.0],
  vr6Taper: [0.0, 0.038644737, 0.07275, 0.10875, 0.133381579, 0.161802632, 0.195907895, 0.398644737, 0.616539474, 0.815486842, 1.0],
};

// dw303_voice::calibrated_env_components(): the fitted VR3 track, R47 = 10.5k
// and the expo ratio normalised at the 535 Hz centre ring. The ratio is the
// sample-rate-independent result of the upstream control-thread pole search
// (Vcf::calibration_current) for the nominal components, embedded verbatim.
const ENV_CALIBRATED = Object.assign({}, ENV, {
  vr3Taper: [0.0, 0.015992842107, 0.048602438627, 0.082664695567, 0.106791530946, 0.132999821583, 0.150492774318, 0.309012150489, 0.662387518618, 0.988512075163, 1.0],
  r47: 10500.0,
  expoIsRatio: 3.0654692368461114,
});

function trackFraction(track, rotation) {
  const position = rotation * 10.0;
  const index = Math.min(Math.trunc(position), 9);
  return track[index] + (track[index + 1] - track[index]) * (position - index);
}
function parallel(a, b) {
  return (a * b) / (a + b);
}
function flush24(x) {
  return Math.abs(x) < 1e-24 ? 0.0 : x;
}
function q31ForwardRoot(x) {
  const logX = log(x);
  const inverse = 1.0 / x;
  const y = x - logX + logX * inverse + 0.5 * logX * (logX - 2.0) * inverse * inverse;
  return y - ((y + log(y) - x) * y) / (y + 1.0);
}
function otaPair(z) {
  const a = Math.abs(z);
  if (a < 1e-4) return z - (z * z * z) / 3.0;
  if (a <= 0.5) {
    const square = z * z;
    return (
      (z * (135135.0 + square * (17325.0 + square * (378.0 + square)))) /
      (135135.0 + square * (62370.0 + square * (3150.0 + 28.0 * square)))
    );
  }
  return tanh(z);
}

// Shared per-stage circuit clock, cached RC coefficients and fixed derived values.
class Circuit {
  constructor(c) {
    this.c = c;
    this.dt = 1.0 / 48000.0;
    this.keyTime = new Float64Array(8).fill(NaN);
    this.keyTau = new Float64Array(8).fill(NaN);
    this.coefK = new Float64Array(8);
    this.coefAverage = new Float64Array(8);
    this.taperKey = NaN;
    this.taperValue = 0;
    const r = parallel(c.r119, c.r120);
    this.accentThreshold = c.diodeDrop + c.otaControlVoltage;
    this.accentSourceWeight = r / c.r119;
    this.accentThresholdWeight = r / c.r120;
    this.accentTauOn = r * c.c36;
    this.accentTauOff = c.r119 * c.c36;
    this.accentInverseR = 1.0 / c.r120;
    this.otaScale = parallel(c.r128, c.r129 + c.r127) * c.otaMirrorRatio;
    this.q31Scale = c.thermalVoltage / (c.r131 + c.r133);
    this.q31LogReference = log((c.q31ReferenceCurrent * (c.r131 + c.r133)) / c.thermalVoltage);
    this.inverseTwoVt = 1.0 / (2.0 * c.thermalVoltage);
    this.lineTau = (c.r161 + c.r165) * c.c56;
    this.lineGain = c.r165 / (c.r161 + c.r165);
    this.mixGain = -c.r153 / c.r156;
    this.cacheInputs();
  }
  cacheInputs() {
    const c = this.c;
    const dt = this.dt;
    this.inputG0 = 1.0 / (c.r121 + dt / (2.0 * c.c21));
    this.inputG1 = 1.0 / (c.r122 + dt / (2.0 * c.c22Vca));
    this.inputDenominator = 1.0 / (1.0 / c.r124 + this.inputG0 + this.inputG1);
    this.inputStep0 = dt / c.c21;
    this.inputStep1 = dt / c.c22Vca;
    this.outputG0 = (2.0 * c.c38) / dt;
    this.outputG1 = (2.0 * c.c59) / dt;
    const b = 1.0 / c.r155;
    const a = this.outputG0 + 1.0 / c.vr8 + b;
    const d = this.outputG1 + b;
    const inverseDet = 1.0 / ((this.outputG0 + 1.0 / c.vr8) * d + b * this.outputG1);
    this.outputInverse0 = d * inverseDet;
    this.outputInverse1 = b * inverseDet;
    this.outputInverse2 = a * inverseDet;
  }
  prepare(rate) {
    this.dt = 1.0 / rate;
    this.cacheInputs();
  }
  knob(x) {
    return clamp(fin(x), 0.0, 1.0);
  }
  // Estimated A-taper for VOLUME (slot 0 only is used upstream).
  audio(x) {
    if (Object.is(this.taperKey, x)) return this.taperValue;
    const y = expm1(4.394449154672439 * x) / 80.0;
    this.taperKey = x;
    this.taperValue = y;
    return y;
  }
  k(slot, time, tau) {
    tau = clamp(tau, 1e-12, 1e12);
    if (!Object.is(this.keyTime[slot], time) || !Object.is(this.keyTau[slot], tau)) {
      const k = -expm1(-time / tau);
      this.keyTime[slot] = time;
      this.keyTau[slot] = tau;
      this.coefK[slot] = k;
      this.coefAverage[slot] = time > 0.0 ? (k * tau) / time : 1.0;
    }
    return this.coefK[slot];
  }
  rc(slot, old, target, time, tau) {
    return flush24(old + (target - old) * this.k(slot, time, tau));
  }
  reference() {
    return this.c.reference * 0.5 + this.c.vbe;
  }
}

class TriggerPulse {
  constructor() {
    this.circuit = new Circuit(ENV);
    this.reset();
  }
  reset() {
    this.drive = 0.0;
    this.previous = false;
  }
  tick(trigger) {
    if (this.drive === 0.0 && !(trigger && !this.previous)) {
      this.previous = trigger;
      return 0.0;
    }
    const c = this.circuit.c;
    if (trigger && !this.previous) this.drive = c.supply - c.vbe;
    this.previous = trigger;
    const on = this.drive / c.r148 > c.vbe / c.r149;
    this.drive = this.circuit.rc(0, this.drive, 0.0, this.circuit.dt, c.r148 * c.c54);
    return on ? c.supply - c.saturation : 0.0;
  }
}

class Meg {
  constructor() {
    this.circuit = new Circuit(ENV);
    this.reset();
  }
  reset() {
    const c = this.circuit.c;
    this.capacitor = c.diodeDrop + 2.0 * c.megDischargeDrop;
  }
  tick(pulse, accent, decay) {
    const c = this.circuit.c;
    pulse = fmin(fmax(fin(pulse), 0.0), c.supply);
    decay = this.circuit.knob(decay);
    const track = trackFraction(c.vr6Taper, decay);
    const r = c.r138 + (accent ? 0.0 : track * c.vr6);
    const floor = c.diodeDrop + 2.0 * c.megDischargeDrop;
    const source = pulse - c.diodeDrop;
    let target;
    let tau;
    let slot;
    if (source > this.capacitor) {
      const rth = parallel(r, c.r152);
      target = (source / c.r152 + floor / r) * rth;
      tau = rth * c.c62;
      slot = 0;
    } else {
      target = floor;
      tau = r * c.c62;
      slot = 1;
    }
    this.capacitor = this.circuit.rc(slot, this.capacitor, target, this.circuit.dt, tau);
    return fmax(this.capacitor - 2.0 * c.vbe, 0.0);
  }
}

class Accent {
  constructor() {
    this.circuit = new Circuit(ENV);
  }
  reset() {}
  tick(accent, meg, accentKnob) {
    if (!accent) return 0.0;
    const c = this.circuit.c;
    meg = fmin(fmax(fin(meg), 0.0), c.supply);
    const k = this.circuit.knob(accentKnob);
    const resistance = c.vr7 * k * (1.0 - k);
    const source = meg * k;
    const threshold = c.diodeDrop + c.otaControlVoltage;
    const load = c.r119 + c.r120;
    if (source > threshold) return (source * load + threshold * resistance) / (load + resistance);
    return source;
  }
}

class AccentSweep {
  constructor() {
    this.circuit = new Circuit(ENV);
    this.reset();
  }
  reset() {
    this.capacitor = this.circuit.reference();
    this.networkKey = NaN;
  }
  updateNetwork(k) {
    const c = this.circuit.c;
    const ra = c.r46 + k * c.vr4b;
    const rb = (1.0 - k) * c.vr4b;
    const load = c.r72 + c.r71;
    const rth = parallel(ra, load);
    const wd = rb > 0.0 ? 1.0 / ra + 1.0 / load + 1.0 / rb : 1.0;
    this.rb = rb;
    this.offFraction = load / (rb + load);
    this.offTau = (rb + load) * c.c13;
    this.onTau = (rb + rth) * c.c13;
    this.targetSource = rth / ra;
    this.targetReference = rth / load;
    this.wiperSource = 1.0 / ra / wd;
    this.wiperReference = 1.0 / load / wd;
    this.wiperCapacitor = rb > 0.0 ? 1.0 / rb / wd : 1.0;
    this.networkKey = k;
  }
  tick(accentWiper, resonance) {
    const circuit = this.circuit;
    const c = circuit.c;
    const source = fmin(fmax(fin(accentWiper), 0.0), c.supply) - c.diodeDrop;
    const k = circuit.knob(resonance);
    const reference = circuit.reference();
    if (!Object.is(this.networkKey, k)) this.updateNetwork(k);
    const offW = reference + (this.capacitor - reference) * this.offFraction;
    const onTarget = source * this.targetSource + reference * this.targetReference;
    let conducting = source > offW;
    let remaining = circuit.dt;
    if (!conducting && source > reference) {
      const cross = reference + (source - reference) / this.offFraction;
      const next = circuit.rc(0, this.capacitor, reference, remaining, this.offTau);
      if (next < cross && this.capacitor > cross) {
        const time = clamp(this.offTau * log((this.capacitor - reference) / (cross - reference)), 0.0, remaining);
        this.capacitor = cross;
        remaining -= time;
        conducting = true;
      }
    }
    this.capacitor = conducting
      ? circuit.rc(1, this.capacitor, onTarget, remaining, this.onTau)
      : circuit.rc(0, this.capacitor, reference, remaining, this.offTau);
    if (this.rb === 0.0) return this.capacitor;
    if (conducting) return source * this.wiperSource + reference * this.wiperReference + this.capacitor * this.wiperCapacitor;
    return reference + (this.capacitor - reference) * this.offFraction;
  }
}

class FilterControl {
  constructor() {
    this.circuit = new Circuit(ENV_CALIBRATED);
    this.reset();
  }
  reset() {
    this.netCutoff = NaN;
    this.netEnv = NaN;
    this.key0 = NaN;
    this.key1 = NaN;
    this.key2 = NaN;
    this.key3 = NaN;
    this.cachedCurrent = 0;
  }
  updateNetwork(cutoff, env) {
    const c = this.circuit.c;
    const reference = this.circuit.reference();
    const position = cutoff * 10.0;
    const index = Math.min(Math.trunc(position), 9);
    const kc = c.vr3Taper[index] + (c.vr3Taper[index + 1] - c.vr3Taper[index]) * (position - index);
    const ke = trackFraction(c.vr5Taper, env);
    const lowC = c.r47 + kc * c.vr3;
    const highC = (1.0 - kc) * c.vr3;
    const vw = reference + ((c.supply - reference) * lowC) / (lowC + highC);
    const rw = parallel(lowC, highC);
    const lowE = c.r61 + ke * c.vr5;
    const highE = (1.0 - ke) * c.vr5;
    const fraction = lowE / (lowE + highE);
    const re = c.r63 + parallel(lowE, highE);
    const denominator = 1.0 / c.r71 + 1.0 / re + 1.0 / c.r72;
    this.cutoffCurrent = c.expoIsRatio * fmax((vw - reference - c.vbe) / (c.r73 + c.tm3 + rw), 0.0);
    this.envExponent = fraction / re / denominator / c.thermalVoltage;
    this.sweepExponent = 1.0 / c.r72 / denominator / c.thermalVoltage;
    this.compliance = fmax((c.reference - c.vbe - reference - c.saturation) / c.r69, 0.0);
    this.netCutoff = cutoff;
    this.netEnv = env;
  }
  // Q11 collector (total ladder tail) current, amperes.
  ladderCurrent(cutoff, envMod, meg, sweepWiper) {
    const circuit = this.circuit;
    const c = circuit.c;
    cutoff = circuit.knob(cutoff);
    const env = circuit.knob(envMod);
    meg = fmin(fmax(fin(meg), 0.0), c.supply);
    const sweep = fmin(fmax(fin(sweepWiper), 0.0), c.supply);
    if (Object.is(this.key0, cutoff) && Object.is(this.key1, env) && Object.is(this.key2, meg) && Object.is(this.key3, sweep)) {
      return this.cachedCurrent;
    }
    const reference = circuit.reference();
    if (!Object.is(this.netCutoff, cutoff) || !Object.is(this.netEnv, env)) this.updateNetwork(cutoff, env);
    const exponent = this.envExponent * (meg - reference) + this.sweepExponent * (sweep - reference);
    const current = fmin(this.cutoffCurrent * exp2(clamp(exponent, -80.0, 40.0) * Math.LOG2E), this.compliance);
    this.key0 = cutoff;
    this.key1 = env;
    this.key2 = meg;
    this.key3 = sweep;
    this.cachedCurrent = current;
    return current;
  }
}

class Veg {
  constructor() {
    this.circuit = new Circuit(ENV);
    this.reset();
  }
  reset() {
    const c = this.circuit.c;
    this.capacitor = c.supply;
    this.base = 0.0;
    this.gate = true;
    this.gateDrive = c.q36Vbe;
    this.collectorCurrent = 0.0;
  }
  setGate(gate) {
    this.gate = gate;
  }
  tick(pulse) {
    const circuit = this.circuit;
    const c = circuit.c;
    const dt = circuit.dt;
    pulse = fmin(fmax(fin(pulse), 0.0), c.supply);
    const source = fmax(pulse - c.diodeDrop, 0.0);
    const baseR = c.r130 * (c.beta + 1.0);
    if (source > this.base) {
      const r = parallel(c.r134, baseR);
      const target = (source / c.r134 + c.vbe / baseR) * r;
      this.base = circuit.rc(0, this.base, target, dt, r * c.c41);
    } else if (this.base > c.vbe) {
      this.base = circuit.rc(1, this.base, c.vbe, dt, baseR * c.c41);
    }
    const available = c.beta * fmax((this.base - c.vbe) / baseR, 0.0);
    const rdis = c.r130 + c.r132;
    const target = fmax(c.saturation, this.capacitor - available * rdis);
    if (available > 1e-12 && this.capacitor > c.saturation) {
      const r = parallel(c.r123, rdis);
      const v = (target / rdis + c.supply / c.r123) * r;
      this.capacitor = circuit.rc(2, this.capacitor, v, dt, r * c.c42);
    } else {
      this.capacitor = circuit.rc(3, this.capacitor, c.supply, dt, c.r123 * c.c42);
    }
    this.capacitor = fmin(this.capacitor + (this.collectorCurrent * dt) / (c.q31Beta * c.c42), c.supply);
    const capacity =
      this.gateDrive === c.q36Vbe
        ? c.q36ReferenceCurrent
        : c.q36ReferenceCurrent * exp((this.gateDrive - c.q36Vbe) / c.thermalVoltage);
    const emitterLoad = this.collectorCurrent * (1.0 + 1.0 / c.q31Beta);
    const gateVoltage = clamp(c.r145 * (capacity - emitterLoad), 0.0, fmax(c.supply - c.saturation, 0.0));
    const baseCurrent = capacity / c.beta;
    const discharge = this.gateDrive / c.r142 + baseCurrent;
    const charge = this.gate ? (c.supply - c.saturation - this.gateDrive) / c.r143 : 0.0;
    this.gateDrive = flush24(clamp(this.gateDrive + (dt * (charge - discharge)) / c.c72, 0.0, c.q36Vbe));
    if (gateVoltage > c.diodeDrop) {
      const scale = circuit.q31Scale;
      const x = (gateVoltage - c.diodeDrop - c.vbe - this.capacitor) / c.thermalVoltage + circuit.q31LogReference;
      let y;
      if (x >= -80.0 && x < -16.0) {
        const z = exp(fmax(x, -80.0));
        y = z * (1.0 + z * (-1.0 + 1.5 * z));
      } else if (x >= 32.0) {
        y = q31ForwardRoot(x);
      } else {
        y = x > 1.0 ? x - log(x) : exp(fmax(x, -80.0));
        const iterations = Math.abs(x) > 16.0 ? 2 : 4;
        for (let i = 0; i < iterations; i++) {
          y -= ((y + log(y) - x) * y) / (y + 1.0);
          y = fmax(y, 1e-36);
        }
      }
      this.collectorCurrent = flush24(scale * y);
    } else {
      this.collectorCurrent = 0.0;
    }
    return this.collectorCurrent;
  }
}

class Vca {
  constructor() {
    this.circuit = new Circuit(ENV);
    this.reset();
  }
  reset() {
    this.inputCap0 = 0.0;
    this.inputCap1 = 0.0;
    this.accentCap = 0.0;
    this.outputCap = 0.0;
    this.outputLoadCap = 0.0;
    this.current = 0.0;
  }
  tick(vcfOutput, vcfTap, vegCurrent, accentWiper) {
    const circuit = this.circuit;
    const c = circuit.c;
    const u0 = clamp(fin(vcfOutput), -24.0, 24.0);
    const u1 = clamp(fin(vcfTap), -24.0, 24.0);
    const veg = clamp(fin(vegCurrent), 0.0, 1e-3);
    const accent = fmin(fmax(fin(accentWiper), 0.0), c.supply);
    const threshold = circuit.accentThreshold;
    const targetOn = accent * circuit.accentSourceWeight + threshold * circuit.accentThresholdWeight;
    const tauOn = circuit.accentTauOn;
    const tauOff = circuit.accentTauOff;
    let remaining = circuit.dt;
    let on = this.accentCap > threshold;
    const target = on ? targetOn : accent;
    const tau = on ? tauOn : tauOff;
    const next = circuit.rc(on ? 0 : 1, this.accentCap, target, remaining, tau);
    if ((this.accentCap - threshold) * (next - threshold) < 0.0) {
      const time = clamp(tau * log((this.accentCap - target) / (threshold - target)), 0.0, remaining);
      remaining -= time;
      this.accentCap = threshold;
      on = !on;
      this.accentCap = circuit.rc(on ? 0 : 1, this.accentCap, on ? targetOn : accent, remaining, on ? tauOn : tauOff);
    } else {
      this.accentCap = next;
    }
    this.current = veg + fmax((this.accentCap - threshold) * circuit.accentInverseR, 0.0);
    const g0 = circuit.inputG0;
    const g1 = circuit.inputG1;
    const vdiff = (g0 * (u0 - this.inputCap0) + g1 * (u1 - this.inputCap1)) * circuit.inputDenominator;
    const i0 = g0 * (u0 - this.inputCap0 - vdiff);
    const i1 = g1 * (u1 - this.inputCap1 - vdiff);
    this.inputCap0 = flush24(this.inputCap0 + circuit.inputStep0 * i0);
    this.inputCap1 = flush24(this.inputCap1 + circuit.inputStep1 * i1);
    const z = vdiff * circuit.inverseTwoVt;
    const pair = otaPair(z);
    const swing = circuit.otaScale * this.current * pair;
    let buffer = fmin(fmax(c.reference + swing, c.saturation), c.supply - c.saturation);
    buffer = buffer - c.reference;
    const b = 1.0 / c.r155;
    const rhs38 = circuit.outputG0 * this.outputCap + (1.0 / c.vr8 + b) * buffer;
    const rhs59 = circuit.outputG1 * this.outputLoadCap + b * buffer;
    const mid38 = circuit.outputInverse0 * rhs38 - circuit.outputInverse1 * rhs59;
    const mid59 = circuit.outputInverse2 * rhs59 - circuit.outputInverse1 * rhs38;
    this.outputCap = flush24(2.0 * mid38 - this.outputCap);
    this.outputLoadCap = flush24(2.0 * mid59 - this.outputLoadCap);
    return flush24(buffer - mid38);
  }
}

class OutputStage {
  constructor() {
    this.circuit = new Circuit(ENV);
    this.reset();
  }
  reset() {
    this.volumeCap = 0.0;
    this.mixCap = 0.0;
    this.lineCap = 0.0;
    this.networkKey = NaN;
  }
  updateNetwork(volume) {
    const k = this.circuit.audio(volume);
    const c = this.circuit.c;
    const r = c.r155 + c.vr8 * k * (1.0 - k);
    this.fraction = k;
    this.gain = -c.r153 / r;
    this.tau = r * c.c59;
    this.networkKey = volume;
  }
  tick(vca, volume, mixIn) {
    const circuit = this.circuit;
    const c = circuit.c;
    vca = clamp(fin(vca), -24.0, 24.0);
    volume = circuit.knob(volume);
    const mix = clamp(fin(mixIn), -24.0, 24.0);
    if (!Object.is(this.networkKey, volume)) this.updateNetwork(volume);
    const dt = circuit.dt;
    // high_pass(slot 0): VOLUME wiper into C59
    let delta = vca * this.fraction - this.volumeCap;
    let k = circuit.k(0, dt, this.tau);
    this.volumeCap = flush24(this.volumeCap + delta * k);
    const a = flush24(delta * circuit.coefAverage[0]);
    // high_pass(slot 1): MIX IN into C58
    delta = mix - this.mixCap;
    k = circuit.k(1, dt, c.r156 * c.c58);
    this.mixCap = flush24(this.mixCap + delta * k);
    const b = flush24(delta * circuit.coefAverage[1]);
    const sum = fmin(fmax(this.gain * a + circuit.mixGain * b, -c.reference), c.supply - c.reference);
    // high_pass(slot 2): C56 line coupling
    delta = sum - this.lineCap;
    k = circuit.k(2, dt, circuit.lineTau);
    this.lineCap = flush24(this.lineCap + delta * k);
    return flush24(delta * circuit.coefAverage[2]) * circuit.lineGain;
  }
}

/* ======================================================================== *
 *  ravet-signal: f64 elliptic half-band decimator (ConfiguredHalfBand2x)    *
 * ======================================================================== */
// HalfBandIirDesign::from_attenuation(0.1, 110.0): order 15, coefficients as
// produced by the upstream AGM/Jacobi design (printed in shortest round-trip form).
const HB_DIRECT = [0.02956201779161416, 0.23647102099689224, 0.5453236510711319, 0.8979365307798135];
const HB_DELAYED = [0.1128925569095422, 0.38458001645140955, 0.7145421497126001];

class HalfBandDecimator {
  constructor() {
    this.states = new Float64Array(7);
    this.delayed = 0;
  }
  reset() {
    this.states.fill(0);
    this.delayed = 0;
  }
  downsample(x0, x1) {
    const s = this.states;
    let x = x0;
    for (let i = 0; i < 4; i++) {
      const a = HB_DIRECT[i];
      const y = a * x + s[i];
      s[i] = x - a * y;
      x = y;
    }
    const direct = x;
    x = x1;
    for (let i = 0; i < 3; i++) {
      const a = HB_DELAYED[i];
      const y = a * x + s[4 + i];
      s[4 + i] = x - a * y;
      x = y;
    }
    const result = (direct + this.delayed) * 0.5;
    this.delayed = x;
    return result;
  }
}

/* ======================================================================== *
 *  dw303-voice + dw303-engine mapping                                       *
 * ======================================================================== */
const MIN_CIRCUIT_RATE = 176400.0;
const MAX_CIRCUIT_RATE = 384000.0;
const STAGE_MIN_RATE = 44100.0;
const MAX_DECIMATION_STAGES = 6;
const VCO_BAND_LIMIT_HZ = 20000.0;
const FULL_SCALE_VOLTS = 10.192;
const KNOB_SMOOTHING_SECONDS = 0.005;
const LOWEST_C_KEY = 24; // MIDI key of sequencer note 0 (C1, 32.70 Hz)
const OUTPUT_GAIN_DB = 18.0;
const KNOB_NAMES = ['tuning', 'cutoff', 'resonance', 'envMod', 'decay', 'accent', 'volume'];
const DEFAULTS = { tuning: 0.5, cutoff: 0.5, resonance: 0.5, envMod: 0.5, decay: 0.5, accent: 0.5, volume: 0.7, waveform: 0, quality: 1 };

// Returns { over: n } or { under: n } (dw303_voice::oversampling_for).
function oversamplingFor(hostRate) {
  if (!(finite(hostRate) && hostRate > 0)) return null;
  const valid = (rate) => rate >= STAGE_MIN_RATE && rate <= MAX_CIRCUIT_RATE;
  const factors = [1, 2, 4, 8, 16, 32, 64];
  let f = factors.find((n) => valid(hostRate * n) && hostRate * n >= MIN_CIRCUIT_RATE);
  if (f === undefined) f = factors.slice().reverse().find((n) => valid(hostRate * n));
  if (f !== undefined) return { over: f, under: 0 };
  const u = [2, 4, 8, 16].find((n) => valid(hostRate / n));
  return u === undefined ? null : { over: 0, under: u };
}

// Engine parameter storage: f32, clamped, -0 normalised; stepped ranges snapped.
function canonicalKnob(value) {
  if (!finite(value)) return null;
  const v = clamp(Math.fround(value), 0, 1);
  return v === 0 ? 0 : v;
}
function canonicalSwitch(value) {
  if (!finite(value)) return null;
  const v = clamp(Math.fround(value), 0, 1);
  return Math.fround(Math.round(v) / 1);
}

class Dw303Voice {
  // sampleRate: host rate in Hz. params: optional initial panel settings.
  constructor(sampleRate, params) {
    const ratio = oversamplingFor(sampleRate);
    if (!ratio) throw new RangeError(`Dw303Voice: unsupported sample rate ${sampleRate}`);
    this.sampleRate = sampleRate;
    this.ratio = ratio;
    this.pitch = new PitchCv();
    this.vco = new Vco();
    this.vcf = new Vcf();
    this.trigger = new TriggerPulse();
    this.meg = new Meg();
    this.veg = new Veg();
    this.accent = new Accent();
    this.sweep = new AccentSweep();
    this.filterControl = new FilterControl();
    this.vca = new Vca();
    this.outputStage = new OutputStage();
    this.decimators = [];
    for (let i = 0; i < MAX_DECIMATION_STAGES; i++) this.decimators.push(new HalfBandDecimator());
    this.scratch = new Float64Array(1 << MAX_DECIMATION_STAGES);
    this.underPhase = 0;
    this.underPrevious = 0;
    this.underCurrent = 0;
    this.underTrigger = false;
    // Panel state (engine parameters, f32 values) and the voice's knob targets.
    this.params = Object.assign({}, DEFAULTS);
    this.target = new Float64Array(7);
    this.knobs = new Float64Array(7);
    this.targetSquare = false;
    this.square = false;
    this.knobsSettled = true;
    // Sequencer/keyboard control state (dw303_voice::VoiceInput).
    this.note = 0;
    this.gate = false;
    this.triggerPending = false;
    this.accentOn = false;
    this.slideOn = false;
    this.outputGain = Math.pow(10, OUTPUT_GAIN_DB / 20.0);

    const rate = ratio.over ? sampleRate * ratio.over : sampleRate / ratio.under;
    this.circuitRate = rate;
    this.pitch.prepare(rate);
    this.vco.prepare(rate);
    this.vcf.prepare(rate);
    for (const s of [this.trigger, this.meg, this.veg, this.accent, this.sweep, this.filterControl, this.vca, this.outputStage]) {
      s.circuit.prepare(rate);
    }
    this.vco.setBandLimit(Math.min(0.45 * sampleRate, VCO_BAND_LIMIT_HZ));
    this.knobCoefficient = 1.0 - exp(-1.0 / (KNOB_SMOOTHING_SECONDS * rate));
    if (params) this.setParams(params);
    else this.pushControls();
    this.reset();
  }

  // Panel controls; any subset. Knobs are rotations 0..1 (tuning, cutoff,
  // resonance, envMod, decay, accent, volume); waveform 0 = saw, 1 = square;
  // quality 1 = full circuit (default), 0 = economy (linear ladder diodes).
  // Changes are slewed over ~5 ms like the hardware pots.
  setParams(p) {
    for (const name of KNOB_NAMES) {
      if (p[name] !== undefined) {
        const v = canonicalKnob(+p[name]);
        if (v !== null) this.params[name] = v;
      }
    }
    if (p.waveform !== undefined) {
      const v = canonicalSwitch(+p.waveform);
      if (v !== null) this.params.waveform = v;
    }
    if (p.quality !== undefined) {
      const v = canonicalSwitch(+p.quality);
      if (v !== null) this.params.quality = v;
    }
    this.pushControls();
  }

  getParams() {
    return Object.assign({}, this.params);
  }

  pushControls() {
    const p = this.params;
    for (let i = 0; i < 7; i++) this.target[i] = p[KNOB_NAMES[i]];
    this.targetSquare = p.waveform >= 0.5;
    this.knobsSettled = false;
    this.vcf.setQuality(p.quality >= 0.5 ? QUALITY_FULL : QUALITY_ECONOMY);
  }

  // Start a note. midiNote: MIDI key (24 = lowest C, 32.70 Hz; the DAC tops out
  // at key 76). accent: the step's accent. slide: this note is slid INTO from
  // the previous one (the previous step had its slide flag set and kept its
  // gate high): no new attack, the pitch glides through the slide RC.
  noteOn(midiNote, accent = false, slide = false) {
    const key = Math.round(+midiNote) || 0;
    this.note = clamp(key - LOWEST_C_KEY, 0, 255);
    this.gate = true;
    this.accentOn = !!accent;
    this.slideOn = !!slide;
    this.triggerPending = !slide;
  }

  // Gate low. As in the sequencer, accent and slide stay latched until the
  // next step (the TB-303 releases the gate halfway through a step).
  noteOff() {
    this.gate = false;
  }

  // A rest step / all keys released: gate low, accent and slide cleared.
  rest() {
    this.gate = false;
    this.accentOn = false;
    this.slideOn = false;
  }

  // Discharge every capacitor and restart (knobs snap to their targets).
  reset() {
    this.pitch.reset();
    this.vco.reset();
    this.vcf.reset();
    this.trigger.reset();
    this.meg.reset();
    this.veg.reset();
    this.accent.reset();
    this.sweep.reset();
    this.filterControl.reset();
    this.vca.reset();
    this.outputStage.reset();
    for (const d of this.decimators) d.reset();
    this.underPhase = 0;
    this.underPrevious = 0;
    this.underCurrent = 0;
    this.underTrigger = false;
    this.knobs.set(this.target);
    this.square = this.targetSquare;
    this.knobsSettled = true;
  }

  smoothKnobs() {
    if (this.knobsSettled) return;
    const k = this.knobCoefficient;
    const cur = this.knobs;
    const tgt = this.target;
    let same = true;
    for (let i = 0; i < 7; i++) {
      const delta = tgt[i] - cur[i];
      if (Math.abs(delta) < 1.0e-7) cur[i] = tgt[i];
      else cur[i] += delta * k;
      if (!(cur[i] === tgt[i])) same = false;
    }
    this.square = this.targetSquare;
    this.knobsSettled = same;
  }

  // One oversampled circuit tick; returns the OUTPUT jack voltage.
  tickCircuit(trigger) {
    this.smoothKnobs();
    const k = this.knobs; // tuning, cutoff, resonance, envMod, decay, accent, volume
    const cv = this.pitch.tick(this.note, this.slideOn);
    this.vco.tick(cv, k[0]);
    const waveform = this.square ? this.vco.outSquare : this.vco.outSaw;
    const pulse = this.trigger.tick(trigger);
    const meg = this.meg.tick(pulse, this.accentOn, k[4]);
    const accentWiper = this.accent.tick(this.accentOn, meg, k[5]);
    const sweep = this.sweep.tick(accentWiper, k[2]);
    const ladderCurrent = this.filterControl.ladderCurrent(k[1], k[3], meg, sweep);
    this.veg.setGate(this.gate);
    const vegCurrent = this.veg.tick(pulse);
    this.vcf.tick(waveform, ladderCurrent, k[2]);
    const vca = this.vca.tick(this.vcf.output, this.vcf.resonanceTap, vegCurrent, accentWiper);
    return this.outputStage.tick(vca, k[6], 0.0);
  }

  // One host-rate sample, digital full scale (before the engine's output gain).
  tick() {
    const trigger = this.triggerPending;
    this.triggerPending = false;
    if (this.ratio.over) {
      const factor = this.ratio.over;
      const x = this.scratch;
      for (let i = 0; i < factor; i++) x[i] = this.tickCircuit(trigger && i === 0);
      let count = factor;
      let stage = 0;
      while (count > 1) {
        const d = this.decimators[stage];
        for (let i = 0; i < count >> 1; i++) x[i] = d.downsample(x[2 * i], x[2 * i + 1]);
        count >>= 1;
        stage++;
      }
      return x[0] / FULL_SCALE_VOLTS;
    }
    const divisor = this.ratio.under;
    this.underTrigger = this.underTrigger || trigger;
    if (this.underPhase === 0) {
      const t = this.underTrigger;
      this.underTrigger = false;
      this.underPrevious = this.underCurrent;
      this.underCurrent = this.tickCircuit(t);
    }
    const t = this.underPhase / divisor;
    this.underPhase = (this.underPhase + 1) % divisor;
    return (this.underPrevious + (this.underCurrent - this.underPrevious) * t) / FULL_SCALE_VOLTS;
  }

  // Render out[offset .. offset+length) (mono, engine output level incl. +18 dB).
  process(out, offset = 0, length = out.length - offset) {
    const end = offset + length;
    const gain = this.outputGain;
    for (let i = offset; i < end; i++) out[i] = this.tick() * gain;
  }
}

Dw303Voice.LOWEST_C_KEY = LOWEST_C_KEY;
Dw303Voice.DEFAULTS = Object.freeze(Object.assign({}, DEFAULTS));
// Exposed for verification only.
Dw303Voice.math = { exp, log, expm1, exp2, tanh, sincos: (x) => (sincos(x), [SC_S, SC_C]), cos };

if (typeof module !== 'undefined' && module.exports) module.exports = { Dw303Voice };
else globalThis.Dw303Voice = Dw303Voice;

// Ported from DW-303 by mo0kid (https://github.com/mo0kid/DW-303), licensed GPL-3.0.
//
// DW-303 front-panel sequencer. This file is a line-by-line port of the crate
// dw303-sequencer (model.rs, clock.rs, playback.rs, edit.rs) and of the
// sequencer side of dw303-engine (link.rs lamp/status encoding, factory.rs and
// the engine's panel/preview/voice glue in lib.rs) to plain JavaScript. It
// keeps the upstream rules, operation order and numbers so that, given the
// same panel actions and transport, it produces the same voice commands.
// Thread exchange (atomics, mutexes) is replaced by a plain queue.
//
// This program is free software: you can redistribute it and/or modify it
// under the terms of the GNU General Public License as published by the Free
// Software Foundation, either version 3 of the License, or (at your option)
// any later version. It is distributed WITHOUT ANY WARRANTY; see the GNU
// General Public License (https://www.gnu.org/licenses/) for details.
//
// No DOM, no imports: runs in an AudioWorkletGlobalScope and in Node. Every
// top-level name lives inside one function scope, so this file can be
// concatenated with dw303-dsp.js and dw303-worklet.js into one module.
//
// Representation notes (Rust -> JS):
// - PatternRef is its flat memory index 0..63 (group * 16 + section * 8 + pattern).
// - Pattern stores its sixteen pitch entries as parallel arrays (pitch, octave,
//   accent, slide) next to `time`; a Track stores `pattern`/`transpose` arrays.
// - Octave Down/Mid/Up = 0/1/2, Time Note/Tie/Rest = 0/1/2, Section A/B = 0/1,
//   Mode TrackWrite/TrackPlay/PatternPlay/PatternWrite = 0..3,
//   EditMode Normal/Pitch/Time = 0..2, Led Off/On/Blink = 0/1/2.
// - Rust u8 arithmetic that can only wrap in a release build is masked with
//   `& 255`, which is what the shipped (release) plug-in does.
(function (root) {
  'use strict';

  /* ====================================================================== *
   *  model.rs                                                               *
   * ====================================================================== */
  const Octave = Object.freeze({ Down: 0, Mid: 1, Up: 2 });
  const Time = Object.freeze({ Note: 0, Tie: 1, Rest: 2 });
  const Section = Object.freeze({ A: 0, B: 1 });

  const ref = (group, section, pattern) => group * 16 + (section ? 8 : 0) + pattern;
  const refGroup = (r) => r >> 4;
  const refSection = (r) => (r >> 3) & 1;
  const refPattern = (r) => r & 7;
  const withGroup = (r, g) => ref(g, refSection(r), refPattern(r));
  const withSection = (r, s) => ref(refGroup(r), s, refPattern(r));
  const withPattern = (r, p) => ref(refGroup(r), refSection(r), p);

  class Pattern {
    constructor() {
      this.pitch = new Uint8Array(16);
      this.octave = new Uint8Array(16).fill(Octave.Mid);
      this.accent = new Uint8Array(16);
      this.slide = new Uint8Array(16);
      this.time = new Uint8Array(16); // Time.Note
      this.length = 16;
      this.triplet = false;
    }
    step(i) {
      return { pitch: this.pitch[i], octave: this.octave[i], accent: !!this.accent[i], slide: !!this.slide[i] };
    }
    setStep(i, s) {
      this.pitch[i] = s.pitch;
      this.octave[i] = s.octave === undefined ? Octave.Mid : s.octave;
      this.accent[i] = s.accent ? 1 : 0;
      this.slide[i] = s.slide ? 1 : 0;
    }
    copyFrom(p) {
      this.pitch.set(p.pitch);
      this.octave.set(p.octave);
      this.accent.set(p.accent);
      this.slide.set(p.slide);
      this.time.set(p.time);
      this.length = p.length;
      this.triplet = p.triplet;
      return this;
    }
    clone() {
      return new Pattern().copyFrom(this);
    }
    equals(p) {
      return this.length === p.length && this.triplet === p.triplet && eqArr(this.pitch, p.pitch) &&
        eqArr(this.octave, p.octave) && eqArr(this.accent, p.accent) && eqArr(this.slide, p.slide) && eqArr(this.time, p.time);
    }
  }
  function eqArr(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  const TRACK_CAPACITY = 64;
  class Track {
    constructor() {
      this.pattern = new Uint8Array(TRACK_CAPACITY); // PatternRef index
      this.transpose = new Int8Array(TRACK_CAPACITY);
      this.length = 0;
    }
    copyFrom(t) {
      this.pattern.set(t.pattern);
      this.transpose.set(t.transpose);
      this.length = t.length;
      return this;
    }
    clone() {
      return new Track().copyFrom(this);
    }
    equals(t) {
      return this.length === t.length && eqArr(this.pattern, t.pattern) && eqArr(this.transpose, t.transpose);
    }
    // copy_within(start..end, dest) on both entry arrays.
    copyWithin(start, end, dest) {
      this.pattern.copyWithin(dest, start, end);
      this.transpose.copyWithin(dest, start, end);
    }
  }

  class Bank {
    constructor() {
      this.patterns = [];
      for (let i = 0; i < 64; i++) this.patterns.push(new Pattern());
    }
    clone() {
      const b = new Bank();
      for (let i = 0; i < 64; i++) b.patterns[i].copyFrom(this.patterns[i]);
      return b;
    }
    equals(b) {
      for (let i = 0; i < 64; i++) if (!this.patterns[i].equals(b.patterns[i])) return false;
      return true;
    }
  }

  class Memory {
    constructor() {
      this.bank = new Bank();
      this.tracks = [];
      for (let i = 0; i < 7; i++) this.tracks.push(new Track());
    }
    clone() {
      const m = new Memory();
      m.bank = this.bank.clone();
      for (let i = 0; i < 7; i++) m.tracks[i].copyFrom(this.tracks[i]);
      return m;
    }
    copyFrom(m) {
      for (let i = 0; i < 64; i++) this.bank.patterns[i].copyFrom(m.bank.patterns[i]);
      for (let i = 0; i < 7; i++) this.tracks[i].copyFrom(m.tracks[i]);
      return this;
    }
    equals(m) {
      if (!this.bank.equals(m.bank)) return false;
      for (let i = 0; i < 7; i++) if (!this.tracks[i].equals(m.tracks[i])) return false;
      return true;
    }
  }

  // Binary codec/validation failure; decode never accepts partial or trailing data.
  class DataError extends Error {
    constructor(code) {
      super(code);
      this.code = code; // BufferTooSmall | BadMagic | UnsupportedVersion | InvalidValue | TrailingData
    }
  }
  class Writer {
    constructor(bytes) {
      this.bytes = bytes;
      this.pos = 0;
    }
    put(b) {
      if (this.pos >= this.bytes.length) throw new DataError('BufferTooSmall');
      this.bytes[this.pos++] = b;
    }
  }
  class Reader {
    constructor(bytes) {
      this.bytes = bytes;
      this.pos = 0;
    }
    get() {
      if (this.pos >= this.bytes.length) throw new DataError('BufferTooSmall');
      return this.bytes[this.pos++];
    }
  }
  const inRange = (x, lo, hi) => x >= lo && x <= hi;

  function writePattern(p, w) {
    if (!inRange(p.length, 1, 16)) throw new DataError('InvalidValue');
    w.put(p.length);
    w.put(p.triplet ? 1 : 0);
    for (let i = 0; i < 16; i++) {
      if (p.pitch[i] > 12) throw new DataError('InvalidValue');
      if (p.octave[i] > 2) throw new DataError('InvalidValue');
      w.put(p.pitch[i] | (p.octave[i] << 4) | ((p.accent[i] ? 1 : 0) << 6) | ((p.slide[i] ? 1 : 0) << 7));
      if (p.time[i] > 2) throw new DataError('InvalidValue');
      w.put(p.time[i]);
    }
  }
  function readPattern(r) {
    const length = r.get();
    const triplet = r.get();
    if (!inRange(length, 1, 16) || triplet > 1) throw new DataError('InvalidValue');
    const p = new Pattern();
    p.length = length;
    p.triplet = triplet !== 0;
    for (let i = 0; i < 16; i++) {
      const b = r.get();
      if ((b & 15) > 12) throw new DataError('InvalidValue');
      const octave = (b >> 4) & 3;
      if (octave > 2) throw new DataError('InvalidValue');
      p.pitch[i] = b & 15;
      p.octave[i] = octave;
      p.accent[i] = (b & 64) !== 0 ? 1 : 0;
      p.slide[i] = (b & 128) !== 0 ? 1 : 0;
      const t = r.get();
      if (t > 2) throw new DataError('InvalidValue');
      p.time[i] = t;
    }
    return p;
  }
  function writeBank(b, w) {
    for (const p of b.patterns) writePattern(p, w);
  }
  function readBank(r) {
    const b = new Bank();
    for (let i = 0; i < 64; i++) b.patterns[i] = readPattern(r);
    return b;
  }
  function writeTrack(t, w) {
    if (t.length > TRACK_CAPACITY) throw new DataError('InvalidValue');
    w.put(t.length);
    for (let i = 0; i < TRACK_CAPACITY; i++) {
      if (!inRange(t.transpose[i], -12, 12)) throw new DataError('InvalidValue');
      if (t.pattern[i] >= 64) throw new DataError('InvalidValue');
      w.put(t.pattern[i]);
      w.put(t.transpose[i] + 12);
    }
  }
  function readTrack(r) {
    const length = r.get();
    if (length > TRACK_CAPACITY) throw new DataError('InvalidValue');
    const t = new Track();
    t.length = length;
    for (let i = 0; i < TRACK_CAPACITY; i++) {
      const p = r.get();
      if (p >= 64) throw new DataError('InvalidValue');
      t.pattern[i] = p;
      const b = r.get();
      if (b > 24) throw new DataError('InvalidValue');
      t.transpose[i] = b - 12;
    }
    return t;
  }
  function writeMemory(m, w) {
    writeBank(m.bank, w);
    for (const t of m.tracks) writeTrack(t, w);
  }
  function readMemory(r) {
    const m = new Memory();
    m.bank = readBank(r);
    for (let i = 0; i < 7; i++) m.tracks[i] = readTrack(r);
    return m;
  }
  const PATTERN_SIZE = 34;
  const BANK_SIZE = 64 * PATTERN_SIZE;
  const TRACK_SIZE = 129;
  const MEMORY_SIZE = BANK_SIZE + 7 * TRACK_SIZE;
  const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0));
  function codec(cls, magic, size, write, read) {
    const MAGIC = ascii(magic);
    cls.ENCODED_SIZE = size + 5;
    // Encode into caller-owned storage (or a new exact-size array); returns
    // bytes written. Throws DataError; on error a prefix may be overwritten.
    cls.prototype.encode = function (output) {
      const w = new Writer(output || new Uint8Array(cls.ENCODED_SIZE));
      for (const b of MAGIC) w.put(b);
      w.put(1);
      write(this, w);
      return output ? w.pos : w.bytes;
    };
    // Decode and validate every stored entry, including unused entries.
    cls.decode = function (input) {
      const r = new Reader(input);
      for (const b of MAGIC) if (r.get() !== b) throw new DataError('BadMagic');
      if (r.get() !== 1) throw new DataError('UnsupportedVersion');
      const result = read(r);
      if (r.pos !== input.length) throw new DataError('TrailingData');
      return result;
    };
    // Returns null when valid, or the DataError.
    cls.prototype.validate = function () {
      try {
        this.encode(new Uint8Array(cls.ENCODED_SIZE));
        return null;
      } catch (e) {
        if (e instanceof DataError) return e;
        throw e;
      }
    };
  }
  codec(Pattern, 'D3PT', PATTERN_SIZE, writePattern, readPattern);
  codec(Bank, 'D3BK', BANK_SIZE, writeBank, readBank);
  codec(Track, 'D3TR', TRACK_SIZE, writeTrack, readTrack);
  codec(Memory, 'D303', MEMORY_SIZE, writeMemory, readMemory);

  // base64url without padding (AudioWorkletGlobalScope has no btoa/atob).
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  function toBase64Url(bytes) {
    let s = '';
    let i = 0;
    for (; i + 2 < bytes.length; i += 3) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      s += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
    }
    if (i < bytes.length) {
      const n = (bytes[i] << 16) | ((i + 1 < bytes.length ? bytes[i + 1] : 0) << 8);
      s += B64[n >> 18] + B64[(n >> 12) & 63];
      if (i + 1 < bytes.length) s += B64[(n >> 6) & 63];
    }
    return s;
  }
  function fromBase64Url(text) {
    const s = String(text).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    if (s.length % 4 === 1) throw new DataError('InvalidValue');
    const out = new Uint8Array(Math.floor((s.length * 3) / 4));
    let bits = 0;
    let acc = 0;
    let o = 0;
    for (let i = 0; i < s.length; i++) {
      const v = B64.indexOf(s[i]);
      if (v < 0) throw new DataError('InvalidValue');
      acc = (acc << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[o++] = (acc >> bits) & 255;
      }
    }
    return out.subarray(0, o);
  }

  /* ====================================================================== *
   *  MIDI (the subset of ravet-foundation's MidiMessage the sequencer uses) *
   * ====================================================================== */
  // Accepts a byte array; returns { kind, channel, key, velocity, controller }.
  function midiKind(bytes) {
    const [status, a = 0, b = 0] = bytes;
    const channel = status & 15;
    if (status >= 0x80 && status <= 0x8f) return { kind: 'NoteOff', channel, key: a, velocity: b };
    if (status >= 0x90 && status <= 0x9f) {
      return b === 0 ? { kind: 'NoteOff', channel, key: a, velocity: 0 } : { kind: 'NoteOn', channel, key: a, velocity: b };
    }
    if (status >= 0xb0 && status <= 0xbf) return { kind: 'ControlChange', channel, controller: a, value: b };
    switch (status) {
      case 0xf8: return { kind: 'TimingClock' };
      case 0xfa: return { kind: 'Start' };
      case 0xfb: return { kind: 'Continue' };
      case 0xfc: return { kind: 'Stop' };
      case 0xff: return { kind: 'Reset' };
      default: return { kind: 'Other' };
    }
  }

  /* ====================================================================== *
   *  clock.rs                                                               *
   * ====================================================================== */
  const ClockSource = Object.freeze({ Internal: 0, Host: 1, Midi: 2 });
  const isNum = (x) => typeof x === 'number';
  // f64 -> i64 cast (saturating truncation; NaN -> 0) followed by floor.
  function castI64(x) {
    if (x !== x) return 0;
    if (x >= 9223372036854775807) return 9223372036854775807;
    if (x <= -9223372036854775808) return -9223372036854775808;
    return Math.trunc(x);
  }
  function floorI64(x) {
    const i = castI64(x);
    return x < i ? i - 1 : i;
  }
  function stepEvent(running, edge, resync, index, phase) {
    return { running, edge, resync, index, phase };
  }
  const NO_EVENT = Object.freeze(stepEvent(false, false, false, 0, 0));

  // Allocation-free clock. Call MIDI handlers before `tick` at their sample offset.
  class StepClock {
    constructor() {
      this.rate = 48000.0;
      this.tempo = 120.0;
      this._source = ClockSource.Internal;
      this.running = false;
      this.triplet = false;
      this.sample = 0;
      this.anchorSample = 0;
      this.anchorBeat = 0.0;
      this.last = null;
      this.resync = false;
      this.midiPulse = 0;
      this.midiStarted = false;
      this.pulseSample = 0;
      this.pulseInterval = 1000.0;
      this.midiEdge = false;
      this.invalid = 0;
    }
    // Configure sample rate and reset timing history. Returns false if invalid.
    prepare(sampleRate) {
      if (!(isNum(sampleRate) && Number.isFinite(sampleRate)) || !inRange(sampleRate, 1000.0, 1536000.0)) return false;
      this.rate = sampleRate;
      this.reset();
      return true;
    }
    reset() {
      this.running = false;
      this.sample = 0;
      this.anchorSample = 0;
      this.anchorBeat = 0.0;
      this.last = null;
      this.resync = false;
      this.midiPulse = 0;
      this.midiStarted = false;
      this.pulseSample = 0;
      this.pulseInterval = (this.rate * 60.0) / (this.tempo * 24.0);
      this.midiEdge = false;
    }
    setSource(source) {
      if (this._source !== source) {
        this._source = source;
        this.reset();
      }
    }
    source() {
      return this._source;
    }
    isRunning() {
      return this.running;
    }
    invalidInputs() {
      return this.invalid;
    }
    beat() {
      return this.anchorBeat + ((this.sample - this.anchorSample) * this.tempo) / (60.0 * this.rate);
    }
    setTempo(bpm) {
      if (!(isNum(bpm) && Number.isFinite(bpm)) || !inRange(bpm, 0.0, 1000.0) || bpm === 0.0) {
        this.invalid += 1;
        return;
      }
      this.anchorBeat = this.beat();
      this.anchorSample = this.sample;
      this.tempo = bpm;
    }
    setTriplet(triplet) {
      if (this.triplet !== triplet) {
        this.triplet = triplet;
        this.last = null;
        this.resync = true;
      }
    }
    start() {
      this.reset();
      this.running = true;
      this.resync = true;
    }
    stop() {
      if (this.running) {
        this.anchorBeat = this.beat();
        this.anchorSample = this.sample;
      }
      this.running = false;
      this.midiEdge = false;
    }
    resume() {
      this.anchorSample = this.sample;
      this.running = true;
      this.resync = true;
      this.last = null;
    }
    // Block-start host context: { playing?, beatPosition?, tempo?, discontinuity? }.
    // Missing (undefined/null) fields retain existing values.
    beginHostBlock(transport) {
      if (this._source !== ClockSource.Host) return;
      const t = transport || {};
      const wasRunning = this.running;
      const running = t.playing === undefined || t.playing === null ? wasRunning : !!t.playing;
      let jump = !!t.discontinuity || running !== wasRunning;
      let position = null;
      if (t.beatPosition !== undefined && t.beatPosition !== null) {
        const b = t.beatPosition;
        if (isNum(b) && Number.isFinite(b) && Math.abs(b) < 1.0e12) position = b;
        else this.invalid += 1;
      }
      if (position !== null) jump = jump || Math.abs(position - this.beat()) > 1.0e-7;
      let tempoChange = false;
      if (t.tempo !== undefined && t.tempo !== null) {
        const bpm = t.tempo;
        if (isNum(bpm) && Number.isFinite(bpm) && bpm > 0.0 && bpm <= 1000.0) {
          tempoChange = bpm !== this.tempo;
          if (tempoChange) this.setTempo(bpm);
        } else {
          this.invalid += 1;
        }
      }
      if (jump || tempoChange) {
        this.anchorBeat = position !== null ? position : this.anchorBeat;
        this.anchorSample = this.sample;
      }
      this.running = running;
      if (jump) {
        this.last = null;
        this.resync = running;
      }
    }
    // MIDI real-time message (byte array); non-clock messages are ignored.
    midi(bytes) {
      if (this._source !== ClockSource.Midi) return;
      const k = midiKind(bytes).kind;
      if (k === 'Start') this.start();
      else if (k === 'Stop') this.stop();
      else if (k === 'Continue') this.resume();
      else if (k === 'TimingClock' && this.running) {
        if (this.midiStarted) {
          const interval = this.sample - this.pulseSample;
          if (interval > 0) this.pulseInterval = interval;
          this.midiPulse += 1;
        } else {
          this.midiStarted = true;
        }
        this.pulseSample = this.sample;
        const pulses = this.triplet ? 8 : 6;
        this.midiEdge = this.midiPulse % pulses === 0;
      }
    }
    // Timing for one sample; advances exactly one sample while running.
    tick() {
      let out = NO_EVENT;
      if (this.running && (this._source !== ClockSource.Midi || this.midiStarted)) {
        let index;
        let phase;
        if (this._source === ClockSource.Midi) {
          const pulses = this.triplet ? 8 : 6;
          const fraction = Math.min((this.sample - this.pulseSample) / this.pulseInterval, 1.0);
          index = Math.floor(this.midiPulse / pulses);
          phase = ((this.midiPulse % pulses) + fraction) / pulses;
        } else {
          const position = this.beat() * (this.triplet ? 3.0 : 4.0);
          // Snap roundoff at mathematical sample-aligned boundaries only.
          const integral = floorI64(position + 1.0e-9);
          index = integral;
          phase = Math.max(position - integral, 0.0);
        }
        out = stepEvent(
          true,
          this._source === ClockSource.Midi ? this.midiEdge || this.last === null : this.last !== index,
          this.resync,
          index,
          phase,
        );
        this.last = index;
        this.resync = false;
        this.midiEdge = false;
      }
      if (this.running) this.sample += 1;
      return out;
    }
  }

  /* ====================================================================== *
   *  playback.rs                                                            *
   * ====================================================================== */
  // Largest step phase at which an edge still starts a note.
  const EDGE_PHASE_TOLERANCE = 0.25;
  // VoiceCommand: { note (semitones from lowest C), gate, trigger, accent, slide }.
  function cmd(note = 0, gate = false, trigger = false, accent = false, slide = false) {
    return { note, gate, trigger, accent, slide };
  }
  const copyCmd = (c) => ({ note: c.note, gate: c.gate, trigger: c.trigger, accent: c.accent, slide: c.slide });
  const NOMINAL_GATE_FRACTION = 0.5;
  const octaveBase = (o) => (o === Octave.Down ? 0 : o === Octave.Mid ? 12 : 24);
  const clampU8 = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
  const remEuclid = (a, n) => {
    const r = a % n;
    return r < 0 ? r + n : r + 0;
  };

  // Fixed-capacity last-note-priority keyboard (16 channels x 128 keys).
  class MonoNoteInput {
    constructor() {
      this.held = new Uint16Array(2048);
      this.velocities = new Uint8Array(2048);
      this.len = 0;
      this.command = cmd();
      this.threshold = 100;
    }
    reset() {
      this.len = 0;
      this.command = cmd();
    }
    setAccentThreshold(threshold) {
      this.threshold = Math.min(threshold, 127);
    }
    midi(bytes) {
      const m = midiKind(bytes);
      if (m.kind === 'NoteOn') this.noteOn(m.channel, m.key, m.velocity);
      else if (m.kind === 'NoteOff') this.noteOff(m.channel, m.key);
      else if (m.kind === 'ControlChange' && (m.controller === 120 || m.controller === 123)) {
        for (let key = 0; key < 128; key++) this.noteOff(m.channel, key);
      } else if (m.kind === 'Reset') this.reset();
    }
    // { type: 'midi', bytes } | { type: 'noteOn', channel, key, velocity (0..1) } | { type: 'noteOff', channel, key }
    event(data) {
      if (!data) return;
      if (data.type === 'midi') this.midi(data.bytes);
      else if (data.type === 'noteOn') {
        const v = data.velocity;
        if (Number.isFinite(v) && v > 0.0) this.noteOn(data.channel, data.key, Math.trunc(Math.min(Math.max(v, 0), 1) * 127.0 + 0.5));
        else this.noteOff(data.channel, data.key);
      } else if (data.type === 'noteOff') this.noteOff(data.channel, data.key);
    }
    remove(identity) {
      for (let i = 0; i < this.len; i++) {
        if (this.held[i] === identity) {
          this.held.copyWithin(i, i + 1, this.len);
          this.velocities.copyWithin(i, i + 1, this.len);
          this.len -= 1;
          return true;
        }
      }
      return false;
    }
    noteOn(channel, key, velocity) {
      if (channel >= 16 || key >= 128 || velocity >= 128) return;
      if (velocity === 0) {
        this.noteOff(channel, key);
        return;
      }
      const identity = channel * 128 + key;
      const overlap = this.len > 0;
      this.remove(identity);
      if (this.len < this.held.length) {
        this.held[this.len] = identity;
        this.velocities[this.len] = velocity;
        this.len += 1;
      }
      this.command = cmd(key, true, !overlap, velocity >= this.threshold, overlap);
    }
    noteOff(channel, key) {
      if (channel >= 16 || key >= 128) return;
      const identity = channel * 128 + key;
      const current = this.len > 0 && this.held[this.len - 1] === identity;
      if (!this.remove(identity) || !current) return;
      if (this.len === 0) {
        this.command.gate = false;
        this.command.trigger = false;
        this.command.slide = false;
        this.command.accent = false;
      } else {
        this.command = cmd(this.held[this.len - 1] % 128, true, false, this.velocities[this.len - 1] >= this.threshold, true);
      }
    }
    // One sample of live voice state; consumes its one-sample trigger.
    tick() {
      const command = copyCmd(this.command);
      this.command.trigger = false;
      return command;
    }
  }

  const durationsScratch = new Float64Array(64);

  // Pattern/track playback and stopped-sequencer note fallback.
  class Sequencer {
    constructor(gateFraction = NOMINAL_GATE_FRACTION) {
      const valid = Number.isFinite(gateFraction) && inRange(gateFraction, 0.0, 1.0);
      this.clock = new StepClock();
      this.notes = new MonoNoteInput();
      this.gateFraction = valid ? gateFraction : NOMINAL_GATE_FRACTION;
      this.transpose = 0;
      this.previous = cmd();
      this.trackPosition = null; // [cycle, measure, position]
      this.invalid = valid ? 0 : 1;
    }
    prepare(rate) {
      if (!this.clock.prepare(rate)) return false;
      this.reset();
      return true;
    }
    reset() {
      this.clock.reset();
      this.notes.reset();
      this.previous = cmd();
      this.trackPosition = null;
    }
    invalidInputs() {
      return this.invalid + this.clock.invalidInputs();
    }
    setTranspose(semitones) {
      this.transpose = semitones;
    }
    event(data) {
      if (data && data.type === 'midi') this.clock.midi(data.bytes);
      this.notes.event(data);
    }
    tick(pattern) {
      this.clock.setTriplet(pattern.triplet);
      const event = this.clock.tick();
      return this.tickAt(pattern, event);
    }
    tickAt(pattern, e) {
      let phase = e.phase;
      if (!Number.isFinite(phase)) {
        phase = 0.0;
        this.invalid += 1;
      }
      phase = Math.min(Math.max(phase, 0.0), 1.0);
      const event = stepEvent(e.running, e.edge, e.resync, e.index, phase);
      const live = this.notes.tick();
      const result = event.running ? command(pattern, event, this.transpose, this.gateFraction, this.previous.note) : live;
      this.previous = result;
      return copyCmd(result);
    }
    tickTrack(memory, track) {
      return this.tickTrackFrom(memory, track, 0);
    }
    tickTrackFrom(memory, track, startMeasure) {
      this.clock.setTriplet(false);
      const event = this.clock.tick();
      const live = this.notes.tick();
      if (!event.running) {
        this.previous = live;
        return copyCmd(live);
      }
      const chain = memory.tracks[track];
      if (!chain) return this.silence();
      const length = Math.min(chain.length, 64);
      if (length === 0) return this.silence();
      const durations = durationsScratch;
      durations.fill(0);
      let total = 0.0;
      for (let i = 0; i < length; i++) {
        if (chain.pattern[i] >= 64) return this.silence();
        const p = memory.bank.patterns[chain.pattern[i]];
        durations[i] = clampU8(p.length, 1, 16) / (p.triplet ? 3.0 : 4.0);
        total += durations[i];
      }
      let offset = 0.0;
      if (startMeasure < length) {
        offset = -0.0;
        for (let i = 0; i < startMeasure; i++) offset += durations[i];
      }
      const beat = (event.index + event.phase) / 4.0 + offset;
      let local = beat % total;
      if (local < 0.0) local += total;
      let measure = length - 1;
      for (let i = 0; i < length; i++) {
        if (local + 1.0e-9 < durations[i]) {
          measure = i;
          break;
        }
        local -= durations[i];
      }
      const pattern = memory.bank.patterns[chain.pattern[measure]];
      const step = Math.max(local, 0.0) * (pattern.triplet ? 3.0 : 4.0);
      const position = castI64(step + 1.0e-9);
      const c = beat / total;
      const cycle = c < castI64(c) ? castI64(c) - 1 : castI64(c);
      const tp = this.trackPosition;
      const edge = tp === null || tp[0] !== cycle || tp[1] !== measure || tp[2] !== position || event.resync;
      this.trackPosition = [cycle, measure, position];
      const result = trackCommand(
        memory, chain, length, measure, position,
        stepEvent(event.running, edge, event.resync, position, Math.max(step - position, 0.0)),
        this.transpose, this.gateFraction, this.previous.note,
      );
      this.previous = result;
      return copyCmd(result);
    }
    // One local sample of a validated arrangement/temporary panel chain.
    tickChainAt(memory, chain, measure, e) {
      const live = this.notes.tick();
      if (!e.running) {
        this.previous = live;
        return copyCmd(live);
      }
      const length = Math.min(chain.length, 64);
      if (length === 0 || measure >= length) return this.silence();
      for (let i = 0; i < length; i++) if (chain.pattern[i] >= 64) return this.silence();
      let phase = e.phase;
      if (!Number.isFinite(phase)) {
        phase = 0.0;
        this.invalid += 1;
      }
      phase = Math.min(Math.max(phase, 0.0), 1.0);
      const event = stepEvent(e.running, e.edge, e.resync, e.index, phase);
      const result = trackCommand(
        memory, chain, length, measure, Math.max(event.index, 0), event,
        this.transpose, this.gateFraction, this.previous.note,
      );
      this.previous = result;
      return copyCmd(result);
    }
    // Last rendered track measure and local rhythm position: [measure, step] or null.
    trackCursor() {
      const tp = this.trackPosition;
      return tp === null ? null : [tp[1], Math.max(tp[2], 0)];
    }
    silence() {
      this.trackPosition = null;
      this.previous = cmd(this.previous.note);
      return copyCmd(this.previous);
    }
  }

  function pitchSlot(pattern, position) {
    let count = 0;
    const n = Math.min(position, 16);
    for (let i = 0; i < n; i++) if (pattern.time[i] === Time.Note) count++;
    return Math.min(count, 15);
  }
  function command(pattern, e, transpose, gateFraction, retainedNote) {
    const length = clampU8(pattern.length, 1, 16);
    const position = remEuclid(e.index, length);
    const out = cmd(retainedNote);
    if (pattern.time[position] === Time.Rest) return out;
    let sounding = position;
    let found = pattern.time[position] === Time.Note;
    // Ties are sustained time entries, not duplicated pitch entries.
    for (let distance = 1; distance <= 16; distance++) {
      if (found || distance > length) break;
      const back = (position + length - distance) % length;
      const t = pattern.time[back];
      if (t === Time.Rest) break;
      if (t === Time.Note) {
        sounding = back;
        found = true;
      }
    }
    if (!found) return out;
    const slot = pitchSlot(pattern, sounding);
    out.note = clampU8(Math.min(pattern.pitch[slot], 12) + octaveBase(pattern.octave[slot]) + transpose, 0, 127);
    out.accent = !!pattern.accent[slot];
    const next = pattern.time[(position + 1) % length];
    out.gate = next === Time.Tie || !!pattern.slide[slot] || e.phase < gateFraction;
    const previous = (sounding + length - 1) % length;
    let incoming = false;
    if (pattern.time[previous] !== Time.Rest) {
      for (let distance = 1; distance <= 16; distance++) {
        if (distance > length) break;
        const back = (sounding + length - distance) % length;
        const t = pattern.time[back];
        if (t === Time.Rest) break;
        if (t === Time.Note) {
          incoming = !!pattern.slide[pitchSlot(pattern, back)];
          break;
        }
      }
    }
    // VERIFY (upstream): outgoing slide is latched for the source duration.
    out.slide = incoming;
    out.trigger = e.edge && e.phase < EDGE_PHASE_TOLERANCE && pattern.time[position] === Time.Note && (!incoming || e.resync);
    return out;
  }
  const trackPattern = (memory, chain, measure) => memory.bank.patterns[chain.pattern[measure]];
  function prior(memory, chain, length, measure, position) {
    if (position > 0) return [measure, position - 1];
    const m = (measure + length - 1) % length;
    return [m, clampU8(trackPattern(memory, chain, m).length, 1, 16) - 1];
  }
  function precedingNote(memory, chain, length, cursor) {
    for (let i = 0; i < 1024; i++) {
      cursor = prior(memory, chain, length, cursor[0], cursor[1]);
      const t = trackPattern(memory, chain, cursor[0]).time[cursor[1]];
      if (t === Time.Rest) return null;
      if (t === Time.Note) return cursor;
    }
    return null;
  }
  function trackCommand(memory, chain, length, measure, position, e, transpose, gateFraction, retained) {
    const p = trackPattern(memory, chain, measure);
    position = Math.min(position, clampU8(p.length, 1, 16) - 1);
    const current = p.time[position];
    const silent = cmd(retained);
    if (current === Time.Rest) return silent;
    const sounding = current === Time.Note ? [measure, position] : precedingNote(memory, chain, length, [measure, position]);
    if (sounding === null) return silent;
    const [m, pos] = sounding;
    const source = trackPattern(memory, chain, m);
    const slot = pitchSlot(source, pos);
    const before = precedingNote(memory, chain, length, [m, pos]);
    let incoming = false;
    if (before !== null) {
      const bp = trackPattern(memory, chain, before[0]);
      incoming = !!bp.slide[pitchSlot(bp, before[1])];
    }
    const next = position + 1 < clampU8(p.length, 1, 16) ? p.time[position + 1] : trackPattern(memory, chain, (measure + 1) % length).time[0];
    return cmd(
      clampU8(Math.min(source.pitch[slot], 12) + octaveBase(source.octave[slot]) + transpose + chain.transpose[m], 0, 127),
      next === Time.Tie || !!source.slide[slot] || e.phase < gateFraction,
      e.edge && e.phase < EDGE_PHASE_TOLERANCE && current === Time.Note && (!incoming || e.resync),
      !!source.accent[slot],
      incoming,
    );
  }

  /* ====================================================================== *
   *  edit.rs                                                                *
   * ====================================================================== */
  const Mode = Object.freeze({ TrackWrite: 0, TrackPlay: 1, PatternPlay: 2, PatternWrite: 3 });
  const EditMode = Object.freeze({ Normal: 0, Pitch: 1, Time: 2 });
  const Led = Object.freeze({ Off: 0, On: 1, Blink: 2 });
  const ledLit = (l, phase) => l === Led.On || (l === Led.Blink && !!phase);
  const TransportCommand = Object.freeze({ None: 0, Start: 1, Stop: 2, Reset: 3 });
  const isTrackMode = (m) => m === Mode.TrackWrite || m === Mode.TrackPlay;

  // Panel switches. Pitch(0..12), Number(1..8) and Time(t) carry a value.
  const Button = Object.freeze({
    Pitch: (n) => ({ kind: 'Pitch', n }),
    Number: (n) => ({ kind: 'Number', n }),
    Time: (n) => ({ kind: 'Time', n }),
    Down: { kind: 'Down' },
    Up: { kind: 'Up' },
    Accent: { kind: 'Accent' },
    Slide: { kind: 'Slide' },
    Back: { kind: 'Back' },
    Tap: { kind: 'Tap' },
    PitchMode: { kind: 'PitchMode' },
    TimeMode: { kind: 'TimeMode' },
    Function: { kind: 'Function' },
    Clear: { kind: 'Clear' },
    RunStop: { kind: 'RunStop' },
    Delete: { kind: 'Delete' },
    Insert: { kind: 'Insert' },
    Step: { kind: 'Step' },
    Triplet: { kind: 'Triplet' },
  });
  const sameButton = (a, b) => a.kind === b.kind && a.n === b.n;
  const WHITE_PITCHES = [0, 2, 4, 5, 7, 9, 11, 12];
  const FIXED_INDEX = {
    Down: 21, Up: 22, Accent: 23, Slide: 24, Back: 25, Tap: 26, PitchMode: 27, TimeMode: 28,
    Function: 29, Clear: 30, RunStop: 31, Delete: 32, Insert: 33, Step: 34, Triplet: 35,
  };
  const isU8 = (n) => Number.isInteger(n) && n >= 0 && n <= 255;
  // Held-switch identity; white keys and pattern numbers share an identity.
  function buttonIndex(b) {
    if (!b || typeof b !== 'object') return null;
    switch (b.kind) {
      case 'Pitch': {
        if (!isU8(b.n) || b.n > 12) return null;
        const i = WHITE_PITCHES.indexOf(b.n);
        return i < 0 ? b.n : 13 + i;
      }
      case 'Number':
        return isU8(b.n) && b.n >= 1 && b.n <= 8 ? 13 + (b.n - 1) : null;
      case 'Time':
        return b.n === Time.Note ? 36 : b.n === Time.Tie ? 37 : b.n === Time.Rest ? 38 : null;
      default:
        return FIXED_INDEX[b.kind] === undefined ? null : FIXED_INDEX[b.kind];
    }
  }
  const BTN_NUMBER = [null, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => (n ? Button.Number(n) : null));

  // PanelAction constructors.
  const PanelAction = Object.freeze({
    Mode: (mode) => ({ type: 'Mode', value: mode }),
    Group: (n) => ({ type: 'Group', value: n }),
    Track: (n) => ({ type: 'Track', value: n }),
    Section: (s) => ({ type: 'Section', value: s }),
    Press: (button) => ({ type: 'Press', button }),
    Release: (button) => ({ type: 'Release', button }),
  });

  function emptyLeds() {
    return {
      pitch: new Array(13).fill(Led.Off),
      selectors: new Array(8).fill(Led.Off),
      sections: [Led.Off, Led.Off],
      modes: [Led.Off, Led.Off, Led.Off],
      run: Led.Off,
      back: Led.Off,
      modifiers: [Led.Off, Led.Off, Led.Off, Led.Off],
      stepMode: [Led.Off, Led.Off],
      steps: new Array(16).fill(Led.Off),
    };
  }
  function editOutput() {
    return { changed: false, preview: null, transport: TransportCommand.None };
  }

  // Original-style panel controller (edit.rs `Editor`).
  class Editor {
    constructor() {
      const pattern = 0;
      this.mode = Mode.PatternPlay;
      this.edit = EditMode.Normal;
      this.selection = { pattern, track: 0, step: 0, measure: 0 };
      this.held = new Uint8Array(64);
      this.running = false;
      this.pitchCursor = 0;
      this.timeCursor = 0;
      this.recalled = null;
      this.lengthCount = 0;
      this.transpose = 0;
      this.insert = false;
      this.dc = false;
      this.chain = { first: pattern, last: 0 };
      this.playbackChain = new Track();
      this.chainOffset = 0;
      this.clockSwitch = false;
      this.queued = null;
      this.playing = pattern;
      this.playStep = 0;
      this.origin = 0.0;
      this.lastPosition = null; // [pattern index, step]
      this.restart = true;
      this.preview = cmd();
      this.previewOwner = null;
      this.displayed = null;
      this.barNumber = 0;
      this.trackStart = 0;
      // PATT.GROUP position in pattern modes; applies at the next pattern-key press.
      this.groupKnob = 0;
    }
    editMode() {
      return this.edit;
    }
    getSelection() {
      return Object.assign({}, this.selection);
    }
    isRunning() {
      return this.running;
    }
    getChain() {
      return this.chain;
    }
    queuedChain() {
      return this.queued;
    }
    playingPattern() {
      return this.playing;
    }
    down(b) {
      const n = buttonIndex(b);
      return n !== null && this.held[n] !== 0;
    }
    patternIndex() {
      return this.selection.pattern;
    }
    selectChain() {
      const sel = refPattern(this.selection.pattern);
      let first = sel;
      let last = first;
      for (let n = 1; n <= 8; n++) {
        if (this.down(BTN_NUMBER[n]) && Math.floor((n - 1) / 4) === Math.floor(sel / 4)) {
          first = Math.min(first, n - 1);
          last = Math.max(last, n - 1);
        }
      }
      const chain = { first: withPattern(this.selection.pattern, first), last };
      if (this.running && this.mode === Mode.PatternPlay) {
        this.queued = chain;
      } else {
        this.chain = chain;
        this.playing = chain.first;
        this.restart = true;
      }
    }
    rebuildChain() {
      this.chainOffset = 0;
      const first = refPattern(this.chain.first);
      this.playbackChain.length = (this.chain.last - first + 1) & 255;
      for (let i = 0; i < this.playbackChain.length; i++) {
        this.playbackChain.pattern[i] = withPattern(this.chain.first, (first + i) & 7);
        this.playbackChain.transpose[i] = 0;
      }
    }
    normal() {
      this.edit = EditMode.Normal;
      this.recalled = null;
      this.displayed = null;
    }
    // VERIFY (upstream): preview is gated until key/TAP release.
    previewNote(step, owner, out) {
      this.preview = cmd(Math.min(step.pitch, 12) + octaveBase(step.octave), true, true, !!step.accent, false);
      this.previewOwner = owner;
      out.preview = copyCmd(this.preview);
    }
    // Apply one panel edge. Returns the EditOutput, or null for an invalid
    // action (nothing changes). Redundant downs do nothing.
    action(memory, action) {
      const out = editOutput();
      if (!action || typeof action !== 'object') return null;
      const v = action.value;
      switch (action.type) {
        case 'Mode': {
          if (!(Number.isInteger(v) && v >= 0 && v <= 3)) return null;
          const mode = v;
          this.mode = mode;
          this.transpose = 0;
          this.running = false;
          this.normal();
          this.held.fill(0);
          this.insert = false;
          this.dc = false;
          this.queued = null;
          this.restart = true;
          this.previewOwner = null;
          this.preview = cmd();
          out.preview = copyCmd(this.preview);
          out.transport = TransportCommand.Stop;
          // Track modes are tied to the knob's group; adopt any pending group.
          if (isTrackMode(mode) && refGroup(this.selection.pattern) !== this.groupKnob) {
            this.selection.pattern = withGroup(this.selection.pattern, this.groupKnob);
            this.selectChain();
          }
          break;
        }
        case 'Group': {
          if (!isU8(v)) return null;
          if (v >= 4 || (isTrackMode(this.mode) && v !== this.selection.track >> 1)) return null;
          this.groupKnob = v;
          if (isTrackMode(this.mode)) {
            this.selection.pattern = withGroup(this.selection.pattern, v);
            this.normal();
            this.selectChain();
          }
          break;
        }
        case 'Track': {
          if (!isU8(v) || v >= 7) return null;
          // Original track pairs share a pattern group: 1/2=I, 3/4=II, 5/6=III, 7=IV.
          this.selection.track = v;
          this.groupKnob = v >> 1;
          if (isTrackMode(this.mode)) {
            this.selection.pattern = withGroup(this.selection.pattern, v >> 1);
            // Selecting a track restarts track playback from measure 1.
            this.selection.measure = 0;
            this.transpose = 0;
            this.selectChain();
            this.restart = true;
            out.transport = TransportCommand.Reset;
          }
          break;
        }
        case 'Section': {
          if (v !== Section.A && v !== Section.B) return null;
          this.selection.pattern = withSection(this.selection.pattern, v);
          this.selectChain();
          break;
        }
        case 'Release': {
          const b = action.button;
          const n = buttonIndex(b);
          if (n === null) return null;
          this.held[n] = 0;
          if (b.kind === 'Function') this.lengthCount = 0;
          if (b.kind === 'Tap') this.recalled = null;
          if (this.previewOwner !== null && buttonIndex(this.previewOwner) === n) {
            this.preview.gate = false;
            this.preview.trigger = false;
            this.previewOwner = null;
            out.preview = copyCmd(this.preview);
          }
          break;
        }
        case 'Press': {
          const b = action.button;
          const n = buttonIndex(b);
          if (n === null) return null;
          if (this.held[n] !== 0) return out;
          this.held[n] = 1;
          this.press(memory, b, out);
          break;
        }
        default:
          return null;
      }
      return out;
    }
    // PATTERN CLEAR empties timing data (sixteen straight Rests) and keeps pitch data.
    press(memory, b, out) {
      const index = this.patternIndex();
      const writing = this.mode === Mode.PatternWrite && !this.running;
      const k = b.kind;
      // Table-driven stopped Pattern Write submode transitions.
      if (writing) {
        if (k === 'Function') this.edit = EditMode.Normal;
        else if (k === 'PitchMode') this.edit = EditMode.Pitch;
        else if (k === 'TimeMode') this.edit = EditMode.Time;
      }
      const pat = memory.bank.patterns[index];
      if (k === 'RunStop') {
        this.running = !this.running;
        if (this.running) this.trackStart = this.selection.measure;
        if (this.mode !== Mode.PatternWrite) this.normal();
        this.restart = true;
        this.lastPosition = null;
        this.preview.gate = false;
        this.preview.trigger = false;
        out.preview = copyCmd(this.preview);
        out.transport = this.running ? TransportCommand.Start : TransportCommand.Stop;
      } else if (k === 'Function' && (this.mode !== Mode.PatternWrite || !this.running)) {
        this.normal();
        this.lengthCount = 0;
        this.barNumber = 0;
      } else if (k === 'PitchMode' && writing) {
        this.edit = EditMode.Pitch;
        this.pitchCursor = 0;
        this.selection.step = 0;
        this.recalled = null;
        this.displayed = null;
      } else if (k === 'TimeMode' && writing) {
        this.edit = EditMode.Time;
        this.timeCursor = 0;
        this.selection.step = 0;
        this.recalled = null;
      } else if (k === 'Clear') {
        let anyNumber = false;
        for (let n = 1; n <= 8; n++) if (this.down(BTN_NUMBER[n])) anyNumber = true;
        if (writing && this.edit === EditMode.Normal && anyNumber) {
          pat.time.fill(Time.Rest);
          pat.length = 16;
          pat.triplet = false;
          out.changed = true;
          this.pitchCursor = 0;
          this.timeCursor = 0;
          this.selection.step = 0;
        } else if (this.mode === Mode.TrackWrite && this.running) {
          this.dc = true;
        } else if (isTrackMode(this.mode)) {
          this.selection.measure = 0;
          this.trackStart = 0;
          this.restart = true;
          out.transport = TransportCommand.Reset;
        }
      } else if (k === 'Triplet' && writing && this.down(Button.Function)) {
        pat.triplet = true;
        pat.length = 12;
        out.changed = true;
      } else if (k === 'Step' && writing && this.down(Button.Function)) {
        // Counting steps clears timing data. A sixteenth press in 3/4 returns to 4/4.
        if (this.lengthCount === 0) pat.time.fill(Time.Rest);
        this.lengthCount = Math.min(Math.min(this.lengthCount + 1, 255), 16);
        if (this.lengthCount === 16) pat.triplet = false;
        pat.length = this.lengthCount;
        out.changed = true;
      } else if (k === 'Number') {
        this.number(memory, b.n, b, out);
      } else if (k === 'Pitch') {
        const n = b.n;
        if (this.mode === Mode.TrackWrite && this.down(Button.Function) && (n === 0 || n === 2)) {
          this.editTrack(memory, n === 2, out);
        } else {
          const i = WHITE_PITCHES.indexOf(n);
          if (i >= 0) this.number(memory, i + 1, b, out);
          else this.pitch(memory, n, b, out);
        }
      } else if (k === 'Down' || k === 'Up' || k === 'Accent' || k === 'Slide') {
        if (isTrackMode(this.mode) && !this.running && this.down(Button.Function)) {
          if (k === 'Down') this.barDigit(memory, 9);
          else if (k === 'Up') this.barDigit(memory, 0);
        } else if (writing && this.edit === EditMode.Time) {
          const t = k === 'Down' ? Time.Note : k === 'Up' ? Time.Tie : k === 'Accent' ? Time.Rest : null;
          if (t !== null) this.time(memory, t, out);
        } else if (writing && this.edit === EditMode.Pitch) {
          // Accent and slide are written only while TAP recalls a note.
          if (this.recalled === null) return;
          const slot = Math.min(this.recalled, 15);
          if (k === 'Down') pat.octave[slot] = pat.octave[slot] === Octave.Down ? Octave.Mid : Octave.Down;
          else if (k === 'Up') pat.octave[slot] = pat.octave[slot] === Octave.Up ? Octave.Mid : Octave.Up;
          else if (k === 'Accent') pat.accent[slot] = pat.accent[slot] ? 0 : 1;
          else if (k === 'Slide') pat.slide[slot] = pat.slide[slot] ? 0 : 1;
          out.changed = true;
        }
      } else if (k === 'Time' && writing && this.edit === EditMode.Time) {
        this.time(memory, b.n, out);
      } else if (k === 'Back' && writing) {
        if (this.edit === EditMode.Pitch) {
          this.pitchCursor = Math.max(this.pitchCursor - 1, 0);
          this.selection.step = this.pitchCursor;
        } else if (this.edit === EditMode.Time) {
          this.timeCursor = Math.max(this.timeCursor - 1, 0);
          this.selection.step = this.timeCursor;
        }
        this.recalled = null;
      } else if (k === 'Back' && this.mode === Mode.TrackWrite && !this.running) {
        this.selection.measure = Math.max(this.selection.measure - 1, 0);
      } else if (k === 'Tap' && writing && this.edit === EditMode.Pitch) {
        // Only the first `length` pitches can sound, so recall stops there.
        if (this.pitchCursor < clampU8(pat.length, 1, 16)) {
          const slot = this.pitchCursor;
          this.recalled = slot;
          this.displayed = slot;
          this.previewNote(pat.step(slot), b, out);
          this.pitchCursor += 1;
          this.selection.step = slot;
        }
      } else if (k === 'Tap' && writing && this.edit === EditMode.Time) {
        this.time(memory, null, out);
      } else if (k === 'Tap' && this.mode === Mode.TrackWrite && this.running) {
        this.commitMeasure(memory, out);
      } else if (k === 'Delete' && this.mode === Mode.TrackWrite && this.down(Button.Function)) {
        this.editTrack(memory, false, out);
      } else if (k === 'Insert' && this.mode === Mode.TrackWrite && this.down(Button.Function)) {
        this.editTrack(memory, true, out);
      }
    }
    number(memory, n, owner, out) {
      if (isTrackMode(this.mode) && !this.running && this.down(Button.Function)) {
        this.barDigit(memory, n);
      } else if (
        (this.mode === Mode.PatternWrite && !this.running && this.edit === EditMode.Pitch) ||
        ((this.mode === Mode.TrackWrite || this.mode === Mode.PatternPlay) && this.down(Button.PitchMode))
      ) {
        this.pitch(memory, WHITE_PITCHES[n - 1], owner, out);
      } else if (this.edit === EditMode.Normal) {
        this.selection.pattern = ref(this.groupKnob, refSection(this.selection.pattern), n - 1);
        this.selectChain();
        if (this.mode === Mode.TrackWrite) this.transpose = 0;
      }
    }
    // VERIFY (upstream): FUNCTION-held decimal BAR entry uses DOWN=9, UP=0.
    barDigit(memory, digit) {
      this.barNumber = Math.min(Math.min(this.barNumber * 10, 65535) + digit, 999);
      const t = memory.tracks[this.selection.track];
      const length = Math.min(t.length, 64);
      if (this.barNumber >= 1 && this.barNumber <= length) {
        this.selection.measure = this.barNumber - 1;
        const pattern = t.pattern[this.selection.measure];
        this.selection.pattern = pattern;
        this.transpose = t.transpose[this.selection.measure];
        this.chain = { first: pattern, last: refPattern(pattern) };
        this.playing = pattern;
        this.restart = true;
      }
    }
    // VERIFY (upstream): keyboard C is unshifted, C' is +12; DOWN selects -12..0.
    pitch(memory, pitch, owner, out) {
      if ((this.mode === Mode.TrackWrite || this.mode === Mode.PatternPlay) && this.down(Button.PitchMode)) {
        this.transpose = pitch - (this.down(Button.Down) ? 12 : 0);
        if (!this.running) this.previewNote({ pitch, octave: Octave.Mid, accent: false, slide: false }, owner, out);
      } else if (this.mode === Mode.PatternWrite && !this.running && this.edit === EditMode.Pitch) {
        const p = memory.bank.patterns[this.patternIndex()];
        const slot = this.recalled !== null ? this.recalled : this.pitchCursor;
        if (slot >= clampU8(p.length, 1, 16)) return;
        // Pitch-key changes reset flags; WRITE/NEXT property edits keep them.
        if (p.pitch[slot] !== pitch) {
          p.accent[slot] = 0;
          p.slide[slot] = 0;
        }
        p.pitch[slot] = pitch;
        if (this.down(Button.Down)) p.octave[slot] = Octave.Down;
        else if (this.down(Button.Up)) p.octave[slot] = Octave.Up;
        else if (this.recalled === null) p.octave[slot] = Octave.Mid;
        const step = p.step(slot);
        this.displayed = slot;
        out.changed = true;
        this.previewNote(step, owner, out);
        if (this.recalled === null) this.pitchCursor += 1;
        this.selection.step = this.pitchCursor;
      }
    }
    time(memory, value, out) {
      const p = memory.bank.patterns[this.patternIndex()];
      const slot = Math.min(this.timeCursor, 15);
      if (value !== null) {
        p.time[slot] = value;
        out.changed = true;
      }
      this.recalled = slot;
      this.timeCursor = (this.timeCursor + 1) & 255;
      this.selection.step = this.timeCursor;
      if (this.timeCursor >= clampU8(p.length, 1, 16)) {
        this.normal();
        this.selection.step = 0;
      }
    }
    editTrack(memory, insert, out) {
      if (this.running) return;
      const t = memory.tracks[this.selection.track];
      const len = Math.min(t.length, 64);
      const pos = Math.min(this.selection.measure, 63);
      if (insert) {
        this.insert = len < 64 && pos <= len;
      } else if (pos < len) {
        t.copyWithin(pos + 1, len, pos);
        t.pattern[len - 1] = 0;
        t.transpose[len - 1] = 0;
        t.length = len - 1;
        out.changed = true;
        this.selection.measure = Math.min(this.selection.measure, Math.max(t.length - 1, 0));
      }
    }
    commitMeasure(memory, out) {
      const t = memory.tracks[this.selection.track];
      let pos = Math.min(this.selection.measure, 63);
      let wrote = false;
      for (let pattern = refPattern(this.chain.first); pattern <= this.chain.last; pattern++) {
        const len = Math.min(t.length, 64);
        if (this.insert) {
          if (len === 64 || pos > len) break;
          t.copyWithin(pos, len, pos + 1);
          t.length = len + 1;
        }
        t.pattern[pos] = withPattern(this.chain.first, pattern);
        t.transpose[pos] = this.transpose;
        t.length = Math.min(Math.max(t.length, pos + 1), 64);
        wrote = true;
        pos += 1;
        if (pos === 64) break;
      }
      this.insert = false;
      if (this.dc && wrote) {
        t.length = pos;
        this.dc = false;
        this.selection.measure = 0;
      } else {
        this.selection.measure = Math.min(pos, 63);
      }
      this.transpose = 0;
      out.changed = wrote;
    }
    // Apply the result's clock request once on the audio side.
    applyTransport(sequencer, output) {
      switch (output.transport) {
        case TransportCommand.Start:
          sequencer.clock.start();
          break;
        case TransportCommand.Stop:
          sequencer.clock.stop();
          break;
        case TransportCommand.Reset:
          sequencer.clock.start();
          if (!this.running) sequencer.clock.stop();
          break;
        default:
          break;
      }
    }
    // Resolve all logical LEDs (0 off, 1 on, 2 blink).
    leds(memory) {
      const leds = emptyLeds();
      const r = this.running ? this.playing : this.selection.pattern;
      const p = memory.bank.patterns[r];
      leds.sections[refSection(r) === Section.B ? 1 : 0] = Led.On;
      leds.modes[this.edit] = Led.On;
      leds.run = this.running ? Led.On : Led.Off;
      leds.back = this.down(Button.Back) ? Led.On : Led.Off;
      leds.stepMode[p.triplet ? 1 : 0] = Led.On;
      if (this.mode === Mode.PatternPlay) {
        for (let n = refPattern(this.chain.first); n <= this.chain.last; n++) leds.selectors[n] = Led.On;
      }
      leds.selectors[Math.min(refPattern(r), 7)] = Led.Blink;
      if (this.queued !== null) {
        for (let n = refPattern(this.queued.first); n <= this.queued.last; n++) leds.selectors[n] = Led.Blink;
      }
      const cursor = this.running ? this.playStep : Math.min(this.selection.step, 15);
      leds.steps[Math.min(cursor, 15)] = Led.On;
      // Keyboard lamps keep showing pattern selection while running.
      if (!this.running && (this.edit === EditMode.Pitch || this.down(Button.PitchMode))) {
        const slot = Math.min(this.recalled !== null ? this.recalled : this.displayed !== null ? this.displayed : this.pitchCursor, 15);
        const s = p.step(slot);
        const pitch =
          this.down(Button.PitchMode) && (this.mode === Mode.TrackWrite || this.mode === Mode.PatternPlay)
            ? remEuclid(this.transpose, 12)
            : Math.min(s.pitch, 12);
        leds.pitch[pitch] = Led.On;
        const on = [s.octave === Octave.Down, s.octave === Octave.Up, s.accent, s.slide];
        for (let i = 0; i < 4; i++) if (on[i]) leds.modifiers[i] = Led.On;
      } else if (!this.running && this.edit === EditMode.Time) {
        const t = p.time[Math.min(this.recalled !== null ? this.recalled : this.timeCursor, 15)];
        leds.modifiers[t === Time.Note ? 0 : t === Time.Tie ? 1 : 2] = Led.On;
      }
      // FUNCTION exposes the 3/4 indication on the shared UP/triplet lamp.
      if (this.mode === Mode.PatternWrite && !this.running && this.down(Button.Function)) {
        leds.modifiers[1] = p.triplet ? Led.On : Led.Off;
      }
      // The eight white-key lamps have two legends but one physical emitter.
      for (let i = 0; i < 8; i++) {
        const pitch = WHITE_PITCHES[i];
        const led = !this.running && (this.edit !== EditMode.Normal || this.down(Button.PitchMode)) ? leds.pitch[pitch] : leds.selectors[i];
        leds.pitch[pitch] = led;
        leds.selectors[i] = led;
      }
      return leds;
    }
    // Render a panel-selected sample (queued chains, track playback, track-write
    // audition, stopped pitch preview). VERIFY (upstream): a host seek restarts
    // the selected chain at the seek beat.
    tick(sequencer, memory) {
      if (this.mode === Mode.TrackPlay) {
        sequencer.setTranspose(0);
        const command = sequencer.tickTrackFrom(memory, this.selection.track, this.trackStart);
        const cursor = sequencer.trackCursor();
        if (cursor !== null) {
          const [measure, step] = cursor;
          this.selection.measure = measure;
          this.playing = memory.tracks[this.selection.track].pattern[measure];
          this.playStep = Math.min(step, 15);
        }
        return command;
      }
      const triplet = memory.bank.patterns[this.playing].triplet;
      sequencer.clock.setTriplet(triplet);
      const event = sequencer.clock.tick();
      let resync = event.resync;
      if (this.clockSwitch) {
        resync = false;
        this.clockSwitch = false;
      }
      if (!event.running) {
        const live = sequencer.tickAt(memory.bank.patterns[this.patternIndex()], stepEvent(event.running, event.edge, resync, event.index, event.phase));
        const preview = copyCmd(this.preview);
        this.preview.trigger = false;
        return preview.gate || preview.trigger ? preview : live;
      }
      // MIDI phase estimates gate release but cannot invent a received pulse.
      const phase = sequencer.clock.source() === ClockSource.Midi ? Math.min(event.phase, 1.0 - 1.0e-6) : event.phase;
      const beat = (event.index + phase) / (triplet ? 3.0 : 4.0);
      if (this.restart || resync) {
        this.playing = this.mode === Mode.PatternPlay || this.mode === Mode.TrackWrite ? this.chain.first : this.selection.pattern;
        this.origin = beat;
        // Prime Melodies addition (off unless the engine's hostGrid is set): under host sync a restart keeps the
        // host's pattern grid, counted from beat 0, instead of starting the pattern at the restart beat. The
        // pattern then picks up mid-way, in step with the host, after a pause or a seek.
        if (this.hostGrid && sequencer.clock.source() === ClockSource.Host && beat >= 0) {
          const first = memory.bank.patterns[this.playing];
          const span = clampU8(first.length, 1, 16) / (first.triplet ? 3.0 : 4.0);
          this.origin = Math.floor((beat + 1.0e-9) / span) * span;
        }
        this.lastPosition = null;
        this.rebuildChain();
        this.restart = false;
      }
      sequencer.setTranspose(this.transpose);
      // At most one old-pattern boundary is processed.
      const old = memory.bank.patterns[this.playing];
      const duration = clampU8(old.length, 1, 16) / (old.triplet ? 3.0 : 4.0);
      if (beat - this.origin + 1.0e-9 >= duration) {
        this.origin += duration;
        this.lastPosition = null;
        if (this.mode === Mode.PatternPlay || this.mode === Mode.TrackWrite) {
          if (refPattern(this.playing) >= this.chain.last && this.queued !== null) {
            const q = this.queued;
            this.queued = null;
            // Keep the old series as history for the first new pattern's
            // incoming slide/ties, then discard it at the next boundary.
            if (this.chainOffset !== 0) this.rebuildChain();
            const offset = this.playbackChain.length;
            const count = (q.last - refPattern(q.first) + 1) & 255;
            for (let i = 0; i < count; i++) {
              this.playbackChain.pattern[(offset + i) & 255] = withPattern(q.first, (refPattern(q.first) + i) & 7);
              this.playbackChain.transpose[(offset + i) & 255] = 0;
            }
            this.playbackChain.length = (offset + count) & 255;
            if (count === 1) {
              this.playbackChain.pattern[offset + 1] = this.playbackChain.pattern[offset];
              this.playbackChain.transpose[offset + 1] = this.playbackChain.transpose[offset];
              this.playbackChain.length = (this.playbackChain.length + 1) & 255;
            }
            this.chainOffset = offset;
            this.chain = q;
            this.playing = q.first;
          } else {
            if (this.chainOffset !== 0) this.rebuildChain();
            this.playing = withPattern(
              this.playing,
              refPattern(this.playing) >= this.chain.last ? refPattern(this.chain.first) : refPattern(this.playing) + 1,
            );
          }
        }
      }
      const p = memory.bank.patterns[this.playing];
      if (p.triplet !== triplet) this.clockSwitch = true;
      const position = Math.max(Math.max(beat - this.origin, 0.0) * (p.triplet ? 3.0 : 4.0), 0.0);
      const step = castI64(position + 1.0e-9);
      this.playStep = remEuclid(step, clampU8(p.length, 1, 16));
      const lp = this.lastPosition;
      const edge = lp === null || lp[0] !== this.playing || lp[1] !== step;
      this.lastPosition = [this.playing, step];
      const local = stepEvent(event.running, edge, resync, step, Math.max(position - step, 0.0));
      if (this.mode === Mode.PatternPlay || this.mode === Mode.TrackWrite) {
        return sequencer.tickChainAt(
          memory,
          this.playbackChain,
          (this.chainOffset + refPattern(this.playing) - refPattern(this.chain.first)) & 255,
          local,
        );
      }
      return sequencer.tickAt(p, local);
    }
  }

  /* ====================================================================== *
   *  dw303-engine factory.rs + demo pattern (lib.rs)                        *
   * ====================================================================== */
  // Factory patterns: [group 0..3, section 0/1, slot 0..7, name, notation]
  // (original material; group I-A slot 1 holds the demo pattern), and
  // factory tracks: [name, [[group, section, slot], ...]] with no transpose.
  const FACTORY_PATTERNS = [
    [0,0,1,"Octave Pump","C ^C C C! ^C C C ^C~ C C ^C C! D# ^C C F~"],
    [0,0,2,"Minor Walk","A ^A G A C~ D A! . A ^A A! G~ E D C~ A"],
    [0,0,3,"Root Hammer","E! E E ^E E E! G E E! E ^E E D E! E ^E~"],
    [0,0,4,"Rolling Fifths","C G ^C G C! G ^C~ ^D# C G ^C G C! G A# G"],
    [0,0,5,"Low Rider","vA vA A! vA vA C vA vA! vA A vA G~ vA vA E! vA"],
    [0,0,6,"Climber","C D D# F G! G# A# ^C! ^C A# G# G F! D# D C~"],
    [0,0,7,"Stab Line","C! . C . ^C! . C . D#! . C . ^C! . A#~ G"],
    [0,1,0,"Squelch One","C C~ ^C~ C C! D#~ F C C ^C! C~ D# C ^C~ A# G!"],
    [0,1,1,"Glide Path","A~ C~ E~ ^A! A~ G~ E~ C A~ C~ E! ^A~ G E~ D C"],
    [0,1,2,"Accent Chase","D! D D! D ^D! D D! C D! D ^D! D F! D C! A"],
    [0,1,3,"Rubber Band","F~ ^F F~ ^F! F F~ ^F! D# F~ ^F F! D#~ C D# F~ ^F!"],
    [0,1,4,"Wobble Root","G G~ G! G ^G~ G G! F G G~ G! A# ^G~ G F! D"],
    [0,1,5,"Sliding Doors","C~ D#~ G~ ^C! A#~ G~ D#~ C C~ F~ G#~ ^C! A#~ G~ F D#!"],
    [0,1,6,"Syncopated Squeeze","E . E! ^E . E E! . E ^E! . E G! . E D!"],
    [0,1,7,"Acid Bounce","A ^A! A ^A A! ^A A ^A~ ^C! A ^A A! ^A A G! ^A"],
    [1,0,0,"Phrygian Dark","E F E E! F~ E G E E! F E ^E! E D E F!"],
    [1,0,1,"Half Step","C C# C C! C# C ^C C C# C! C ^C~ C# C C! A#"],
    [1,0,2,"Tritone Grind","C F# C! C F#~ ^C C F# C! C F# ^C~ F# C! F# C"],
    [1,0,3,"Deep Pulse","vD vD! vD D vD vD! F vD vD vD! D vD C vD! vD A"],
    [1,0,4,"Minor Cascade","^C A# G# G! F D# D C! ^C A# G# G F! D# D C~"],
    [1,0,5,"Night Drive","A A A! G A A C! A A A! E G A! A C ^A~"],
    [1,0,6,"Octave Spiral","vC C ^C C vC! C ^C~ ^D# vC C ^C! C vC C ^C G!"],
    [1,0,7,"Cold Steel","D# D# ^D#! D# F# D# D#! G# D# ^D# D#! C# D# F#~ G# D#!"],
    [1,1,0,"Tied Groove","C _ C! . ^C _ C . D#! _ C . ^C~ _ C! ."],
    [1,1,1,"Long Slide","A~ _ ^A _ G~ _ E . A~ _ ^C! _ A# _ G ."],
    [1,1,2,"Gate Play","C . C . C! _ . C ^C . C . G! _ . C"],
    [1,1,3,"Broken Beat","E! . . E ^E . E! . . E D . E! . G ."],
    [1,1,4,"Triplet Run","T C ^C G C! ^C G C ^C~ D# C! ^C G"],
    [1,1,5,"Triplet Squelch","T A~ ^A A! G~ A ^A~ C A! ^A E~ G A!"],
    [1,1,6,"Shuffle Dark","T E E! F E ^E~ E E F! E D E ^E!"],
    [1,1,7,"Sparse Accent","C! . . . C . ^C! . . C . . D#! . C ."],
    [2,0,0,"Twitch Logic","C C# ^C! . D# C~ F#! C ^C# . C G#! C~ ^D C# F!"],
    [2,0,1,"Clockwork Glitch","E ^E! F ^F . E G#~ A ^E! . E F E~ ^C E! ."],
    [2,0,2,"Detuned Toy","G A# ^C# G! . G ^G A#~ ^C! G F# . G! ^A# G ^D#"],
    [2,0,3,"Run And Stop","C D D# F# G! G# A# ^C! . . C . ^C! _ . A#"],
    [2,0,4,"Prepared Wire","D# ^D# D#! E . D# A ^D#~ D#! . F# D# ^E! D# . A~"],
    [2,0,5,"Knotted Line","T C ^C! C# G C~ ^F# C! G# ^C C# F! ^C"],
    [2,0,6,"Analogue Bubbles","A ^A! ^A# A E~ F A! ^A ^A# A! C~ ^C A ^A! G# A"],
    [2,0,7,"Calculator Dub","F . F! ^F . F C! . F ^F! . D# F . ^C! ."],
    [2,1,0,"Filter Funk","G . ^G G! . G ^G~ ^A# G . ^G! G F . ^G~ G!"],
    [2,1,1,"Disco Octaves","A ^A A ^A! A ^A A ^A! G ^G G ^G! G ^G G ^G!"],
    [2,1,2,"Robot Strut","E . E ^E! . E G A! . A ^A! G . E D E!"],
    [2,1,3,"Hypnotic Rise","C C C! C C C~ C C C! C C ^C~ C C! C C"],
    [2,1,4,"Endless Pulse","A! A A A! A A A A~ A! A A A! A A ^A~ A"],
    [2,1,5,"Breakbeat Stab","E! . . E! . . ^E! . E! . E! . G! . . A!"],
    [2,1,6,"Rave Siren","D ^D! D ^D! D# ^D#! D# ^D#! F ^F! F ^F! D# ^D#~ D C!"],
    [2,1,7,"Warehouse Hammer","C! C C ^C! C! C D# C! C! C ^C C! F! C D#~ C!"],
  ];
  const FACTORY_TRACKS = [
    ["Acid Set One", [[0,0,0],[0,0,0],[0,0,1],[0,0,1],[0,1,0],[0,1,0],[0,1,1],[0,0,7]]],
    ["Dark Set", [[1,0,0],[1,0,0],[1,0,2],[1,0,2],[1,0,5],[1,0,5],[1,1,0],[1,0,7]]],
  ];

  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B', "C'"];
  // Notation: one token per step; note names, ^ (up) / v (down) prefix,
  // ! (accent) / ~ (slide) suffixes, _ tie, . rest, leading T = triplet.
  // Throws an Error on invalid notation.
  function parsePattern(notation) {
    const pattern = new Pattern();
    const tokens = String(notation).split(/\s+/).filter((t) => t.length > 0);
    let k = 0;
    if (tokens[0] === 'T') {
      pattern.triplet = true;
      k = 1;
    }
    let times = 0;
    let notes = 0;
    for (; k < tokens.length; k++) {
      const token = tokens[k];
      if (times >= 16) throw new Error(`more than 16 steps in ${JSON.stringify(notation)}`);
      if (token === '_') pattern.time[times] = Time.Tie;
      else if (token === '.') pattern.time[times] = Time.Rest;
      else {
        if (notes >= 16) throw new Error(`more than 16 notes in ${JSON.stringify(notation)}`);
        pattern.setStep(notes, parseNote(token));
        notes += 1;
        pattern.time[times] = Time.Note;
      }
      times += 1;
    }
    if (times === 0) throw new Error('empty pattern');
    pattern.length = times;
    return pattern;
  }
  function parseNote(token) {
    let rest = token;
    let octave = Octave.Mid;
    if (rest.startsWith('^')) {
      rest = rest.slice(1);
      octave = Octave.Up;
    } else if (rest.startsWith('v')) {
      rest = rest.slice(1);
      octave = Octave.Down;
    }
    let accent = false;
    let slide = false;
    for (;;) {
      if (rest.endsWith('!')) {
        accent = true;
        rest = rest.slice(0, -1);
      } else if (rest.endsWith('~')) {
        slide = true;
        rest = rest.slice(0, -1);
      } else break;
    }
    const pitch = NOTE_NAMES.indexOf(rest);
    if (pitch < 0) throw new Error(`unknown note ${JSON.stringify(token)}`);
    return { pitch, octave, accent, slide };
  }
  // Fill `memory` with the factory patterns and tracks (empty slots unchanged).
  function installFactory(memory) {
    for (const [group, section, slot, , notation] of FACTORY_PATTERNS) {
      memory.bank.patterns[ref(group, section, slot)] = parsePattern(notation);
    }
    for (let i = 0; i < Math.min(memory.tracks.length, FACTORY_TRACKS.length); i++) {
      const track = memory.tracks[i];
      const measures = FACTORY_TRACKS[i][1];
      for (let j = 0; j < Math.min(measures.length, TRACK_CAPACITY); j++) {
        const [group, section, pattern] = measures[j];
        track.pattern[j] = ref(group, section, pattern);
        track.transpose[j] = 0;
      }
      track.length = measures.length;
    }
  }
  // Factory pattern in group I, section A, pattern 1 (engine lib.rs demo_pattern).
  function demoPattern() {
    const notes = [
      [0, Octave.Mid, true, false], [0, Octave.Mid, false, false], [12, Octave.Mid, false, true], [0, Octave.Mid, false, false],
      [3, Octave.Mid, true, false], [0, Octave.Mid, false, false], [7, Octave.Mid, false, true], [5, Octave.Mid, false, false],
      [0, Octave.Mid, true, false], [10, Octave.Mid, false, false], [0, Octave.Up, false, true], [0, Octave.Mid, false, false],
      [3, Octave.Mid, true, false], [7, Octave.Down, false, false], [5, Octave.Mid, false, true], [7, Octave.Mid, true, false],
    ];
    const pattern = new Pattern();
    notes.forEach(([pitch, octave, accent, slide], i) => pattern.setStep(i, { pitch, octave, accent, slide }));
    pattern.time.fill(Time.Note);
    pattern.time[5] = Time.Rest;
    pattern.time[11] = Time.Tie;
    return pattern;
  }
  // Complete factory bank; other patterns and tracks use codec defaults.
  function factoryMemory() {
    const memory = new Memory();
    memory.bank.patterns[0] = demoPattern();
    installFactory(memory);
    return memory;
  }

  /* ====================================================================== *
   *  dw303-engine link.rs (encoding only; no thread exchange)              *
   * ====================================================================== */
  const CAPACITY = 256;
  // MODE legend detent order (identical to the Mode values above).
  const modeIndex = (mode) => mode;
  // All 50 logical lamps in link.rs order (encode_leds):
  //   0..12 pitch C..C', 13..20 selectors 1..8, 21..22 sections A/B,
  //   23..25 modes NORMAL/PITCH/TIME, 26 run, 27 back,
  //   28..31 modifiers DOWN/UP/ACCENT/SLIDE, 32..33 step mode straight/triplet,
  //   34..49 logical steps 1..16.
  function flattenLeds(l) {
    return [].concat(l.pitch, l.selectors, l.sections, l.modes, [l.run, l.back], l.modifiers, l.stepMode, l.steps);
  }
  function unflattenLeds(a) {
    const l = emptyLeds();
    let i = 0;
    const take = (n) => a.slice(i, (i += n)).map((v) => (v === 1 || v === 2 ? v : 0));
    l.pitch = take(13);
    l.selectors = take(8);
    l.sections = take(2);
    l.modes = take(3);
    [l.run, l.back] = take(2);
    l.modifiers = take(4);
    l.stepMode = take(2);
    l.steps = take(16);
    return l;
  }
  // Pack all 50 logical lamps in two 64-bit words (returned as BigInts).
  function encodeLeds(l) {
    const words = [0n, 0n];
    flattenLeds(l).forEach((v, i) => {
      words[(i / 32) | 0] |= BigInt(v) << BigInt(2 * (i % 32));
    });
    return words;
  }
  function decodeLeds(words) {
    const a = [];
    for (let i = 0; i < 50; i++) a.push(Number((words[(i / 32) | 0] >> BigInt(2 * (i % 32))) & 3n));
    return unflattenLeds(a);
  }
  function buttonWord(b) {
    switch (b.kind) {
      case 'Pitch': return b.n;
      case 'Number': return 256 + b.n;
      case 'Time': return 527 + b.n;
      default: return 512 + ['Down', 'Up', 'Accent', 'Slide', 'Back', 'Tap', 'PitchMode', 'TimeMode', 'Function', 'Clear', 'RunStop', 'Delete', 'Insert', 'Step', 'Triplet'].indexOf(b.kind);
    }
  }
  const FIXED_BY_WORD = ['Down', 'Up', 'Accent', 'Slide', 'Back', 'Tap', 'PitchMode', 'TimeMode', 'Function', 'Clear', 'RunStop', 'Delete', 'Insert', 'Step', 'Triplet'];
  function decodeButton(n) {
    if (n <= 255) return Button.Pitch(n);
    if (n <= 511) return Button.Number(n - 256);
    if (n >= 512 && n <= 526) return Button[FIXED_BY_WORD[n - 512]];
    if (n >= 527 && n <= 529) return Button.Time(n - 527);
    return null;
  }
  function encodeAction(a) {
    switch (a.type) {
      case 'Press': return buttonWord(a.button) >>> 0;
      case 'Release': return ((1 << 16) | buttonWord(a.button)) >>> 0;
      case 'Mode': return ((2 << 16) | a.value) >>> 0;
      case 'Group': return ((3 << 16) | (a.value & 255)) >>> 0;
      case 'Track': return ((4 << 16) | (a.value & 255)) >>> 0;
      case 'Section': return ((5 << 16) | (a.value === Section.B ? 1 : 0)) >>> 0;
      default: return 0xffffffff;
    }
  }
  function decodeAction(w) {
    const n = w & 65535;
    switch (w >>> 16) {
      case 0: { const b = decodeButton(n); return b ? PanelAction.Press(b) : null; }
      case 1: { const b = decodeButton(n); return b ? PanelAction.Release(b) : null; }
      case 2: return n <= 3 ? PanelAction.Mode(n) : null;
      case 3: return PanelAction.Group(n & 255);
      case 4: return PanelAction.Track(n & 255);
      case 5: return PanelAction.Section(n === 0 ? Section.A : Section.B);
      default: return null;
    }
  }
  // Bounded front-panel action queue (single-threaded stand-in for PanelLink's ring).
  class PanelLink {
    constructor() {
      this.ring = new Uint32Array(CAPACITY);
      this.head = 0;
      this.tail = 0;
      this.pending = null; // memory waiting for adoption
    }
    // Returns false when full (caller must retry the same edge).
    push(action) {
      if (this.head - this.tail >= CAPACITY) return false;
      this.ring[this.head % CAPACITY] = encodeAction(action);
      this.head += 1;
      return true;
    }
    pop() {
      if (this.tail === this.head) return null;
      const word = this.ring[this.tail % CAPACITY];
      this.tail += 1;
      return decodeAction(word);
    }
    loadMemory(memory) {
      this.pending = memory;
    }
    adoptMemory() {
      const m = this.pending;
      this.pending = null;
      return m;
    }
  }
  // Display snapshot as link.rs publish_display builds it (status word fields).
  function makeDisplay(editor, memory, running) {
    const s = editor.selection;
    const leds = editor.leds(memory);
    let step;
    if (running) {
      const i = leds.steps.indexOf(Led.On);
      step = i < 0 ? 0 : i;
    } else {
      step = s.step;
    }
    return {
      leds,
      mode: modeIndex(editor.mode),
      editMode: editor.edit,
      group: refGroup(s.pattern),
      sectionB: refSection(s.pattern) === Section.B,
      pattern: refPattern(s.pattern),
      track: s.track,
      step: step & 255,
      running,
    };
  }

  /* ====================================================================== *
   *  dw303-engine lib.rs: panel -> editor -> sequencer -> voice glue        *
   * ====================================================================== */
  // MIDI key of the voice's lowest C (sequencer note index 0).
  const LOWEST_C_KEY = 24;
  const f32 = Math.fround;
  // Engine (non-voice) parameters: canonical f32 values as in params.rs.
  const ENGINE_PARAMS = {
    tempo: { min: 40, max: 300, intervals: 0, def: 120 },
    sync: { min: 0, max: 2, intervals: 2, def: 1 },
    run: { min: 0, max: 1, intervals: 1, def: 0 },
  };
  function canonicalize(range, value) {
    if (!(typeof value === 'number' && Number.isFinite(value))) return null;
    let v = Math.min(Math.max(f32(value), range.min), range.max);
    if (range.intervals) {
      const fraction = (v - range.min) / (range.max - range.min);
      v = f32(range.min + (roundHalfAway(fraction * range.intervals) / range.intervals) * (range.max - range.min));
    }
    return v === 0 ? 0 : v;
  }
  // libm round(): halfway cases away from zero.
  function roundHalfAway(x) {
    const t = Math.trunc(x);
    return Math.abs(x - t) >= 0.5 ? t + Math.sign(x) : t;
  }


  // The engine's audio-thread half: memory, editor, sequencer, preview queue,
  // and the per-sample voice input. `voice` is a Dw303Voice (dw303-dsp.js).
  class Dw303Engine {
    constructor(voice, sampleRate) {
      this.voice = voice;
      this.params = { tempo: f32(120), sync: f32(1), run: 0 };
      this.hostGrid = false; // Prime Melodies: see Editor.tick
      this.sequencer = new Sequencer();
      this.memory = factoryMemory();
      this.editor = new Editor();
      this.link = new PanelLink();
      this.dirty = true;
      this.lastCommand = cmd();
      this.previewActive = false;
      this.previews = [];
      for (let i = 0; i < CAPACITY; i++) this.previews.push(cmd());
      this.previewHead = 0;
      this.previewCount = 0;
      this.display = null;
      this.onMemory = null; // called with the Memory when edits are published
      // prepare(): sequencer at the host rate, controls, voice reset.
      if (!this.sequencer.prepare(sampleRate)) throw new RangeError(`Dw303Engine: unsupported sample rate ${sampleRate}`);
      this.updateControls();
      this.voice.reset();
    }
    // Parameter edit (`apply(EventData::ParameterValue)`): 'tempo', 'sync',
    // 'run' are engine parameters; knob names go to the voice.
    setParameter(name, value) {
      const range = ENGINE_PARAMS[name];
      if (!range) {
        this.voice.setParams({ [name]: value });
        return;
      }
      const v = canonicalize(range, value);
      if (v === null) return;
      this.params[name] = v;
      if (name === 'run' && v >= 0.5 !== this.editor.running) {
        this.panelAction(PanelAction.Press(Button.RunStop));
        this.panelAction(PanelAction.Release(Button.RunStop));
      }
      this.updateControls();
    }
    updateControls() {
      const s = Math.round(this.params.sync);
      const source = s === 0 ? ClockSource.Internal : s === 1 ? ClockSource.Host : ClockSource.Midi;
      const changedSource = this.sequencer.clock.source() !== source;
      this.sequencer.clock.setSource(source);
      if (changedSource && source === ClockSource.Internal && this.editor.running) this.sequencer.clock.start();
      if (source === ClockSource.Internal) this.sequencer.clock.setTempo(this.params.tempo);
    }
    // Non-parameter sample-timed event (MIDI etc.), as `apply(other)`.
    event(data) {
      this.sequencer.event(data);
      this.reflectTransport();
    }
    reflectTransport() {
      const running = this.sequencer.clock.isRunning();
      if (running !== this.editor.running) {
        this.editor.action(this.memory, PanelAction.Press(Button.RunStop));
        this.editor.action(this.memory, PanelAction.Release(Button.RunStop));
      }
    }
    panelAction(action) {
      const out = this.editor.action(this.memory, action);
      if (out === null) return;
      this.dirty = this.dirty || out.changed;
      if (out.preview !== null) {
        this.previewActive = out.preview.gate;
        if (action.type === 'Mode' || (action.type === 'Press' && action.button.kind === 'RunStop')) {
          this.previewHead = 0;
          this.previewCount = 0;
        } else if (this.previewCount < CAPACITY) {
          this.previews[(this.previewHead + this.previewCount) % CAPACITY] = out.preview;
          this.previewCount += 1;
        }
      }
      this.editor.applyTransport(this.sequencer, out);
      this.params.run = this.editor.running ? 1 : 0;
    }
    panelBlock() {
      this.adoptMemory();
      for (let i = 0; i < CAPACITY; i++) {
        if (this.previewCount === CAPACITY) break;
        const action = this.link.pop();
        if (action === null) break;
        this.panelAction(action);
      }
      if (this.dirty) {
        if (this.onMemory) this.onMemory(this.memory);
        this.dirty = false;
      }
    }
    // The first step of panel_block: adopt a pending memory restore.
    adoptMemory() {
      const memory = this.link.adoptMemory();
      if (memory !== null) {
        this.memory = memory;
        this.previewActive = false;
        this.previewHead = 0;
        this.previewCount = 0;
        this.editor = new Editor();
        this.sequencer.reset();
        this.voice.reset();
        this.dirty = true;
        this.params.run = 0;
      }
    }
    voiceInput(command, sequencing) {
      // Stopped: the command comes from MIDI keys, mapped onto the voice range.
      const note = sequencing || this.previewActive ? command.note : Math.max(command.note - LOWEST_C_KEY, 0);
      const v = this.voice;
      v.note = note;
      v.gate = command.gate;
      v.triggerPending = command.trigger;
      v.accentOn = command.accent;
      v.slideOn = command.slide;
    }
    // Render out[offset .. offset+frames). transport: { playing?, beatPosition?,
    // tempo?, discontinuity? } for this block's first sample. events: sorted
    // [{ frame (0-based in block), params } | { frame, reset: true } | { frame, data }].
    process(out, offset, frames, transport, events) {
      this.panelBlock();
      this.sequencer.clock.beginHostBlock(transport || {});
      this.reflectTransport();
      const list = events || [];
      const gain = this.voice.outputGain;
      let next = 0;
      for (let frame = 0; frame < frames; frame++) {
        while (next < list.length && list[next].frame === frame) this.applyEvent(list[next++]);
        const sequencing = this.sequencer.clock.isRunning();
        this.editor.hostGrid = this.hostGrid;
        let command = this.editor.tick(this.sequencer, this.memory);
        const preview = !sequencing && this.previewCount > 0;
        if (this.previewCount > 0) {
          if (preview) command = this.previews[this.previewHead];
          this.previewHead = (this.previewHead + 1) % CAPACITY;
          this.previewCount -= 1;
        }
        this.lastCommand = command;
        this.voiceInput(command, sequencing || preview);
        out[offset + frame] = this.voice.tick() * gain;
      }
      while (next < list.length) this.applyEvent(list[next++]);
      const running = this.sequencer.clock.isRunning();
      this.reflectTransport();
      this.params.run = running ? 1 : 0;
      this.display = makeDisplay(this.editor, this.memory, running);
    }
    applyEvent(e) {
      if (e.params) {
        for (const name of Object.keys(e.params)) this.setParameter(name, e.params[name]);
      } else if (e.reset) {
        this.voice.reset();
      } else if (e.data) {
        this.event(e.data);
      }
    }
    // Queue a validated memory for adoption at the next block (link.load_memory).
    loadMemory(memory) {
      this.link.loadMemory(memory);
    }
  }

  const api = {
    Octave, Time, Section, ref, refGroup, refSection, refPattern,
    Pattern, Track, Bank, Memory, DataError, TRACK_CAPACITY, toBase64Url, fromBase64Url,
    ClockSource, StepClock, EDGE_PHASE_TOLERANCE, MonoNoteInput, Sequencer, cmd,
    Mode, EditMode, Led, ledLit, TransportCommand, Button, PanelAction, Editor, WHITE_PITCHES, buttonIndex, sameButton,
    FACTORY_PATTERNS, FACTORY_TRACKS, parsePattern, installFactory, demoPattern, factoryMemory,
    CAPACITY, modeIndex, flattenLeds, unflattenLeds, encodeLeds, decodeLeds, encodeAction, decodeAction, PanelLink, makeDisplay,
    LOWEST_C_KEY, Dw303Engine,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Dw303Seq = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

// Ported from DW-303 by mo0kid (https://github.com/mo0kid/DW-303), licensed GPL-3.0.
//
// AudioWorkletProcessor "dw303": one monophonic DW-303 voice (dw303-dsp.js),
// mono output, driven either by time-stamped note events applied
// sample-accurately, or by the DW-303 front-panel sequencer (dw303-seq.js)
// running per sample in Host sync, as the DW-303 engine does.
//
// This program is free software: you can redistribute it and/or modify it
// under the terms of the GNU General Public License as published by the Free
// Software Foundation, either version 3 of the License, or (at your option)
// any later version. It is distributed WITHOUT ANY WARRANTY; see the GNU
// General Public License (https://www.gnu.org/licenses/) for details.
//
// Load dw303-dsp.js and dw303-seq.js into the same AudioWorkletGlobalScope
// first (or concatenate dsp + seq + worklet into one module):
//   await ctx.audioWorklet.addModule('dw303.js');
//   const node = new AudioWorkletNode(ctx, 'dw303', {
//     numberOfInputs: 0, outputChannelCount: [1],
//     processorOptions: { params: { cutoff: 0.5, resonance: 0.5 } },
//   });
//
// Messages (node.port.postMessage(msg) or an array of msgs). `at` is in
// AudioContext seconds (ctx.currentTime timeline); omit it to apply at the
// start of the next render quantum. Events at the same frame keep posting order.
//
// Voice events (used while the sequencer is NOT in charge; ignored while it is):
//   { at, type: 'on', note, accent, slide }  note = MIDI key (24 = lowest C)
//   { at, type: 'off' }                      gate low (accent/slide stay latched)
//   { at, type: 'rest' }                     gate low, accent and slide cleared
// Always applied:
//   { at, type: 'params', params: { tuning, cutoff, resonance, envMod, decay,
//                                   accent, waveform, volume, quality } }
//   { at, type: 'reset' }                    discharge the circuit
//   { type: 'clear' }                        drop all pending timed events now
//
// TB-303 sequencing by the page: a normal step is 'on' (slide:false) at the
// step start and 'off' half a step later. A step with its slide flag set sends
// no 'off'; the next step is then sent with slide:true (no new attack, pitch
// glides). Accent is the step's accent flag. A rest step sends 'rest'.
//
// Front-panel sequencer (dw303-seq.js; Host sync, sample-accurate):
//   { type: 'seq', on: true|false }
//       true: the sequencer drives the voice every sample (panel previews
//       while stopped, pattern/track playback while the host transport runs).
//       false: the page's on/off/rest events drive it again; the voice gets
//       a 'rest' at the switch. Panel, selector and memory messages are queued
//       and take effect only while the sequencer is on.
//   { type: 'panel', control: '<id>', pressed: true|false }
//       One physical switch edge (send both edges). <id> is the panel
//       artwork's DOM id; see PANEL_CONTROLS below for the function behind
//       each id (the ids are offset from the printed legends).
//   { type: 'selector', name: 'mode', value: 0..3 }
//       MODE rotary: 0 Track Write, 1 Track Play, 2 Pattern Play, 3 Pattern Write.
//   { type: 'selector', name: 'pattern-group', value: 0..6 }
//       PATT.GROUP / TRACK rotary detents 1..7 (tracks 1/2 = group I,
//       3/4 = II, 5/6 = III, 7 = IV). Also accepted: name 'section', value 0/1.
//   { type: 'transport', playing, bpm, beat, at }
//       Host transport: `beat` (quarter notes) at context time `at`. Send it
//       on play/stop/tempo change/seek and periodically while playing. A
//       message that keeps the playing state and lands within 20 ms of the
//       running extrapolation is treated as continuous (tempo is updated,
//       position kept), so jitter in periodic updates never restarts a
//       pattern; anything else is a seek. Before the first message the
//       sequencer receives no host transport (panel RUN/STOP runs it at
//       120 BPM). After it, as in a DAW, host transport overrides panel
//       RUN/STOP at the next render quantum: map RUN/STOP to the page's
//       own play/stop.
//   { type: 'memory', data: '<base64url>' }
//       Load the complete sequencer memory (DW-303 Memory codec v1,
//       3084 bytes: magic "D303", version 1, 64 patterns x 34 bytes, 7 tracks
//       x 129 bytes). Invalid data is rejected whole: the processor posts
//       { type: 'error', error: 'memory', code }. A load resets the panel to
//       stopped Pattern Play, group I, section A, pattern 1.
// Posted by the processor:
//   { type: 'memory', data: '<base64url>' }  after edits that change memory
//       (at most every 250 ms; also once when the sequencer first runs).
//   { type: 'lamps', lamps: [50 x 0|1|2], leds: { '<led id>': 0|1|2 },
//     status: { mode, edit, group, section, pattern, track, step, running } }
//       whenever they change, at most ~30 per second. 0 off, 1 on, 2 blink
//       (blink with a shared phase; the original editor uses 200 ms halves).
//       status: mode 0..3 as above; edit 0 Normal, 1 Pitch, 2 Time; group
//       0..3; section 0 A, 1 B; pattern 0..7; track 0..6; step 0..15
//       (playing step while running, edit cursor while stopped).
//
// Lamp index -> panel LED (artwork ids; positions checked against the
// rendered DW_303_UI.svg). `leds` in the message applies exactly this table:
//    0 pitch C        -> led-step-1      (white-key lamp, shared with selector 1)
//    1 pitch C#       -> led-pitch-c-sharp
//    2 pitch D        -> led-step-2      (shared with selector 2)
//    3 pitch D#       -> led-pitch-d-sharp
//    4 pitch E        -> led-step-3      (shared with selector 3)
//    5 pitch F        -> led-step-4      (shared with selector 4)
//    6 pitch F#       -> led-pitch-f-sharp
//    7 pitch G        -> led-step-5      (shared with selector 5)
//    8 pitch G#       -> led-pitch-g-sharp
//    9 pitch A        -> led-step-6      (shared with selector 6)
//   10 pitch A#       -> led-pitch-a-sharp
//   11 pitch B        -> led-step-7      (shared with selector 7)
//   12 pitch C'       -> led-step-8      (shared with selector 8)
//   13..20 selector 1..8 -> led-step-1..8 (the editor already gives the shared
//                       white-key lamp one value; `leds` uses on > blink > off)
//   21 section A      -> led-step-11 in NORMAL submode (ACCENT/A/100 lamp)
//   22 section B      -> led-step-12 in NORMAL submode (SLIDE/B/200 lamp)
//   23 mode NORMAL    -> led-pitch-c     (the lamp beside FUNCTION; the id is a misnomer)
//   24 mode PITCH     -> led-function    (the lamp above PITCH MODE)
//   25 mode TIME      -> led-pattern     (the lamp below TIME MODE)
//   26 run            -> led-run         (RUN/BATTERY; `leds` uses the clock state)
//   27 back           -> no LED on the artwork
//   28 modifier DOWN  -> led-step-9      (DOWN/STEP lamp)
//   29 modifier UP    -> led-step-10     (UP/triplet lamp; FUNCTION shows 3/4 here)
//   30 modifier ACCENT-> led-step-11     in PITCH/TIME submodes
//   31 modifier SLIDE -> led-step-12     in PITCH/TIME submodes
//   32 step mode straight, 33 step mode triplet -> no LED on the artwork
//   34..49 logical steps 1..16 -> no LED on the artwork (cursor view only)
/* global AudioWorkletProcessor, registerProcessor, sampleRate, currentFrame, Dw303Voice, Dw303Seq */
'use strict';

// Panel artwork id -> original function, by physical position (the printed
// legends of DW-303_UI.svg; the same bindings as the original editor's
// index.html). Ids whose names differ from their legend are marked *.
//   run-stop    RUN/STOP                             (x 69,  y 571)
// * function    PATTERN CLEAR (D.C. / BAR RESET)     (x 84,  y 477)
//   pitch-mode  PITCH MODE                           (x 245, y 477)
// * key-down    FUNCTION (BAR / NORMAL MODE)         (x 231, y 571)
//   key-c .. key-c-up  keyboard C..C' (white keys also PATTERN 1..8 /
//               SELECTOR 1..8; with FUNCTION in Track Write, C = DEL, D = INS)
// * key-up      DOWN (TRANSPOSE DOWN, time: note);   FUNCTION held: STEP (9)
// * key-accent  UP (TRANSPOSE UP, time: tie);        FUNCTION held: 3/4 triplet (0)
// * key-slide   ACCENT (time: rest); in NORMAL also PATT.SECTION A (100)
// * key-back    SLIDE;               in NORMAL also PATT.SECTION B (200)
//   back        alias of key-back (same switch)
// * clear       TIME MODE                            (x 1353, y 455)
// * time-mode   BACK (D.S.)                          (x 1488, y 477)
//   tap         WRITE/NEXT, TAP (D.S.)               (x 1472, y 571)
const PANEL_CONTROLS = {
  'run-stop': 'RunStop',
  function: 'Clear',
  'pitch-mode': 'PitchMode',
  'key-down': 'Function',
  'key-up': 'Down',
  'key-accent': 'Up',
  'key-slide': 'Accent',
  'key-back': 'Slide',
  back: 'Slide',
  clear: 'TimeMode',
  'time-mode': 'Back',
  tap: 'Tap',
};
const KEY_PITCHES = ['key-c', 'key-c-sharp', 'key-d', 'key-d-sharp', 'key-e', 'key-f', 'key-f-sharp', 'key-g', 'key-g-sharp', 'key-a', 'key-a-sharp', 'key-b', 'key-c-up'];
// Lamp table above as data: artwork LED id -> logical lamp indices.
const BLACK_LEDS = [['led-pitch-c-sharp', 1], ['led-pitch-d-sharp', 3], ['led-pitch-f-sharp', 6], ['led-pitch-g-sharp', 8], ['led-pitch-a-sharp', 10]];
const WHITE_LAMPS = [0, 2, 4, 5, 7, 9, 11, 12];
const HOST_CONTINUITY_SECONDS = 0.02;
const LAMP_INTERVAL_SECONDS = 1 / 30;
const MEMORY_INTERVAL_SECONDS = 0.25;

function combineLamp(a, b) {
  return a === 1 || b === 1 ? 1 : a === 2 || b === 2 ? 2 : 0;
}
// Artwork LEDs from the logical lamps (the original CLAP editor's panel_lamps).
function artworkLeds(lamps, status) {
  const leds = {
    'led-run': status.running ? 1 : 0,
    'led-pitch-c': lamps[23],
    'led-function': lamps[24],
    'led-pattern': lamps[25],
  };
  for (const [id, n] of BLACK_LEDS) leds[id] = lamps[n];
  for (let i = 0; i < 8; i++) leds[`led-step-${i + 1}`] = combineLamp(lamps[WHITE_LAMPS[i]], lamps[13 + i]);
  for (let i = 0; i < 4; i++) leds[`led-step-${i + 9}`] = i >= 2 && status.edit === 0 ? lamps[21 + i - 2] : lamps[28 + i];
  return leds;
}

class Dw303Processor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    // Engine parameters are f32: start from the canonical defaults.
    this.voice = new Dw303Voice(sampleRate, Object.assign({}, Dw303Voice.DEFAULTS, opts.params || {}));
    this.queue = [];
    this.head = 0;
    // Front-panel sequencer (absent if dw303-seq.js was not loaded).
    const S = typeof Dw303Seq !== 'undefined' ? Dw303Seq : null;
    this.S = S;
    this.engine = S ? new S.Dw303Engine(this.voice, sampleRate) : null;
    if (this.engine) this.engine.hostGrid = true; // patterns keep the page's bar grid through pauses (Editor.tick)
    if (this.engine) {
      this.engine.onMemory = () => {
        this.memoryDirty = true;
      };
    }
    this.seqOn = false;
    this.panelQueue = []; // physical edges / selectors, applied at a quantum start
    this.pendingMemory = null;
    this.physicalHeld = new Map(); // control id -> PanelAction button sent on press
    this.host = { known: false, playing: false, bpm: 120, frame: 0, beat: 0 };
    this.memoryDirty = false;
    this.lastMemoryPost = -Infinity;
    this.lastLampPost = -Infinity;
    this.lampKey = '';
    this.lampPending = null;
    this.port.onmessage = (e) => this.receive(e.data);
  }

  receive(data) {
    const list = Array.isArray(data) ? data : [data];
    for (const msg of list) {
      if (!msg || typeof msg !== 'object') continue;
      switch (msg.type) {
        case 'clear':
          this.queue.length = 0;
          this.head = 0;
          continue;
        case 'seq':
        case 'panel':
        case 'selector':
          if (this.engine) this.panelQueue.push(msg);
          continue;
        case 'memory':
          if (this.engine) this.receiveMemory(msg.data, !!msg.delta);
          continue;
        default:
          break;
      }
      const at = msg.at;
      const frame = typeof at === 'number' && Number.isFinite(at) ? Math.round(at * sampleRate) : -Infinity;
      const event = { frame, msg };
      const q = this.queue;
      let i = q.length;
      while (i > this.head && q[i - 1].frame > frame) i--;
      q.splice(i, 0, event);
    }
  }

  // Memory can also travel as its difference from the factory memory: the two encodings XORed byte by byte,
  // trailing zero bytes left off ({ type: 'memory', data, delta: true }). A few edited patterns then make a short
  // string, short enough for a link. Posted memory carries both forms: data (complete) and delta.
  factoryBytes() {
    if (!this.factoryEncoded) this.factoryEncoded = this.S.factoryMemory().encode();
    return this.factoryEncoded;
  }
  memoryDelta(bytes) {
    const f = this.factoryBytes(), x = new Uint8Array(bytes.length);
    for (let i = 0; i < x.length; i++) x[i] = bytes[i] ^ f[i];
    let n = x.length;
    while (n > 0 && x[n - 1] === 0) n--;
    return this.S.toBase64Url(x.subarray(0, n));
  }
  receiveMemory(data, delta) {
    try {
      let bytes = this.S.fromBase64Url(data);
      if (delta) {
        const f = this.factoryBytes();
        if (bytes.length > f.length) throw new this.S.DataError('TrailingData');
        const full = new Uint8Array(f);
        for (let i = 0; i < bytes.length; i++) full[i] ^= bytes[i];
        bytes = full;
      }
      this.pendingMemory = this.S.Memory.decode(bytes);
    } catch (e) {
      this.port.postMessage({ type: 'error', error: 'memory', code: (e && e.code) || String(e) });
    }
  }

  apply(msg, frame) {
    const v = this.voice;
    switch (msg.type) {
      case 'on':
        if (!this.seqOn) v.noteOn(msg.note, !!msg.accent, !!msg.slide);
        break;
      case 'off':
        if (!this.seqOn) v.noteOff();
        break;
      case 'rest':
        if (!this.seqOn) v.rest();
        break;
      case 'params':
        if (msg.params) v.setParams(msg.params);
        break;
      case 'reset':
        v.reset();
        break;
      case 'transport':
        this.hostMessage(msg, frame);
        break;
      default:
        break;
    }
  }

  // Host transport model; the sequencer gets its block-start state.
  hostBeat(frame) {
    const h = this.host;
    return h.playing ? h.beat + ((frame - h.frame) * h.bpm) / (60 * sampleRate) : h.beat;
  }
  hostMessage(msg, frame) {
    const h = this.host;
    const playing = !!msg.playing;
    const bpm = typeof msg.bpm === 'number' && Number.isFinite(msg.bpm) && msg.bpm > 0 ? msg.bpm : h.bpm;
    const beat = typeof msg.beat === 'number' && Number.isFinite(msg.beat) ? msg.beat : this.hostBeat(frame);
    const here = this.hostBeat(frame);
    const continuous = h.known && playing === h.playing && Math.abs(beat - here) <= (h.bpm / 60) * HOST_CONTINUITY_SECONDS;
    h.beat = continuous ? here : beat;
    h.frame = frame;
    h.playing = playing;
    h.bpm = bpm;
    h.known = true;
  }
  hostTransport(frame) {
    const h = this.host;
    if (!h.known) return {};
    return { playing: h.playing, beatPosition: this.hostBeat(frame), tempo: h.bpm };
  }

  // A physical edge -> PanelAction(s), as the original editor's page did.
  panelEdge(msg) {
    const S = this.S;
    const B = S.Button;
    const control = String(msg.control);
    const held = this.physicalHeld;
    if (!msg.pressed) {
      const sent = held.get(control);
      if (!sent) return [];
      held.delete(control);
      return [S.PanelAction.Release(sent)];
    }
    if (held.has(control)) return [];
    let name = PANEL_CONTROLS[control];
    let button;
    const key = KEY_PITCHES.indexOf(control);
    if (key >= 0) button = B.Pitch(key);
    else if (name) {
      const fn = held.has('key-down');
      if (fn && name === 'Down') name = 'Step';
      else if (fn && name === 'Up') name = 'Triplet';
      button = B[name];
    } else return [];
    const actions = [];
    if (!held.has('key-down') && this.engine.editor.editMode() === S.EditMode.Normal && (name === 'Accent' || name === 'Slide')) {
      actions.push(S.PanelAction.Section(name === 'Accent' ? S.Section.A : S.Section.B));
    }
    held.set(control, button);
    actions.push(S.PanelAction.Press(button));
    return actions;
  }

  // Quantum start: memory restore, then panel edges in posting order (the
  // engine's panel_block). Sequencer messages wait while the sequencer is off.
  applyPanel() {
    const S = this.S;
    const eng = this.engine;
    if (this.pendingMemory) {
      eng.loadMemory(this.pendingMemory);
      this.pendingMemory = null;
    }
    eng.adoptMemory();
    const queued = this.panelQueue;
    this.panelQueue = [];
    const waiting = [];
    const handle = (msg) => {
      if (!this.seqOn || eng.previewCount === S.CAPACITY) {
        waiting.push(msg);
        return;
      }
      let actions = [];
      if (msg.type === 'panel') actions = this.panelEdge(msg);
      else if (msg.type === 'selector') {
        const v = msg.value;
        if (msg.name === 'mode') actions = [S.PanelAction.Mode(v)];
        else if (msg.name === 'pattern-group') actions = [S.PanelAction.Track(v)];
        else if (msg.name === 'section') actions = [S.PanelAction.Section(v)];
      }
      for (const a of actions) eng.panelAction(a);
    };
    for (const msg of queued) {
      if (msg.type !== 'seq') {
        handle(msg);
        continue;
      }
      const was = this.seqOn;
      if (!msg.on && was) this.voice.rest();
      this.seqOn = !!msg.on;
      // Switching on applies what was waiting, in posting order.
      if (this.seqOn && !was) for (const m of waiting.splice(0)) handle(m);
    }
    this.panelQueue = waiting;
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const out = output[0];
    const n = out.length;
    const start = currentFrame;
    const q = this.queue;
    if (this.panelQueue.length || this.pendingMemory) this.applyPanel();
    if (this.seqOn) this.processSequencer(out, n, start);
    else {
      let pos = 0;
      while (pos < n) {
        while (this.head < q.length && q[this.head].frame <= start + pos) {
          const e = q[this.head++];
          this.apply(e.msg, Number.isFinite(e.frame) ? e.frame : start + pos);
        }
        const nextFrame = this.head < q.length ? q[this.head].frame : Infinity;
        const end = Math.min(n, nextFrame - start);
        this.voice.process(out, pos, end - pos);
        pos = end;
      }
    }
    if (this.head > 0 && (this.head === q.length || this.head > 256)) {
      q.splice(0, this.head);
      this.head = 0;
    }
    for (let c = 1; c < output.length; c++) output[c].set(out);
    return true;
  }

  // Sequencer quantum: split at transport messages (each piece is one engine
  // block with that host state); params/reset are sample-timed block events.
  processSequencer(out, n, start) {
    const q = this.queue;
    const items = [];
    while (this.head < q.length && q[this.head].frame < start + n) {
      const e = q[this.head++];
      items.push({ rel: Math.max(e.frame, start) - start, frame: e.frame, msg: e.msg });
    }
    const bounds = [0];
    for (const it of items) if (it.msg.type === 'transport' && it.rel > bounds[bounds.length - 1]) bounds.push(it.rel);
    bounds.push(n);
    let k = 0;
    for (let b = 0; b + 1 < bounds.length; b++) {
      const a = bounds[b];
      const end = bounds[b + 1];
      const events = [];
      for (; k < items.length && items[k].rel < end; k++) {
        const it = items[k];
        if (it.msg.type === 'transport') this.hostMessage(it.msg, Number.isFinite(it.frame) ? it.frame : start + a);
        else if (it.msg.type === 'params' && it.msg.params) events.push({ frame: it.rel - a, params: it.msg.params });
        else if (it.msg.type === 'reset') events.push({ frame: it.rel - a, reset: true });
      }
      this.engine.process(out, a, end - a, this.hostTransport(start + a), events);
    }
    this.publish(start + n);
  }

  publish(frame) {
    const eng = this.engine;
    if (this.memoryDirty && frame - this.lastMemoryPost >= MEMORY_INTERVAL_SECONDS * sampleRate) {
      this.memoryDirty = false;
      this.lastMemoryPost = frame;
      const bytes = eng.memory.encode();
      this.port.postMessage({ type: 'memory', data: this.S.toBase64Url(bytes), delta: this.memoryDelta(bytes) });
    }
    const d = eng.display;
    if (!d) return;
    const lamps = this.S.flattenLeds(d.leds);
    const status = {
      mode: d.mode,
      edit: d.editMode,
      group: d.group,
      section: d.sectionB ? 1 : 0,
      pattern: d.pattern,
      track: d.track,
      step: d.step,
      running: d.running,
    };
    const key = lamps.join('') + JSON.stringify(status);
    if (key !== this.lampKey) {
      this.lampKey = key;
      this.lampPending = { type: 'lamps', lamps, leds: artworkLeds(lamps, status), status };
    }
    if (this.lampPending && frame - this.lastLampPost >= LAMP_INTERVAL_SECONDS * sampleRate) {
      this.port.postMessage(this.lampPending);
      this.lampPending = null;
      this.lastLampPost = frame;
    }
  }
}

registerProcessor('dw303', Dw303Processor);
