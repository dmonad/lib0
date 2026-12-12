/* global BigInt */
import * as encoding from './encoding.js'
import * as decoding from './decoding.js'
import * as prng from './prng.js'
import * as t from './testing.js'
import * as string from './string.js'
import * as binary from './binary.js'
import * as buffer from './buffer.js'
import * as number from './number.js'
import * as math from './math.js'

/**
 * @type {Array<(gen: prng.PRNG, i: number, isLast: boolean) => any>}
 */
let genAnyLookupTable = [
  gen => BigInt(prng.int53(gen, number.MIN_SAFE_INTEGER, number.MAX_SAFE_INTEGER)), // TYPE 122
  _gen => undefined, // TYPE 127
  _gen => null, // TYPE 126
  gen => prng.int53(gen, number.MIN_SAFE_INTEGER, number.MAX_SAFE_INTEGER), // TYPE 125
  gen => prng.real53(gen), // TYPE 124 and 123
  _gen => true, // TYPE 121
  _gen => false, // TYPE 120
  gen => prng.utf16String(gen), // TYPE 119
  (gen, depth, toJsonCompatible) => ({ val: genAny(gen, depth + 1, toJsonCompatible) }), // TYPE 118
  (gen, depth, toJsonCompatible) => Array.from({ length: prng.uint32(gen, 0, 20 - depth) }).map(() => genAny(gen, depth + 1, toJsonCompatible)), // TYPE 117
  gen => prng.uint8Array(gen, prng.uint32(gen, 0, 50)) // TYPE 116
]

const genAnyLookupTableJsonCompatible = genAnyLookupTable.slice(1)

if (typeof BigInt === 'undefined') {
  genAnyLookupTable = genAnyLookupTable.slice(1)
}

/**
 * @param {prng.PRNG} gen
 * @param {number} _depth The current call-depth
 */
const genAny = (gen, _depth = 0, toJsonCompatible = false) => prng.oneOf(gen, toJsonCompatible ? genAnyLookupTableJsonCompatible : genAnyLookupTable)(gen, _depth, toJsonCompatible)

/**
 * Check if binary encoding is compatible with golang binary encoding - binary.PutVarUint.
 *
 * Result: is compatible up to 32 bit: [0, 4294967295] / [0, 0xffffffff]. (max 32 bit unsigned integer)
 */
export const testGolangBinaryEncodingCompatibility = () => {
  const tests = [
    { in: 0, out: [0] },
    { in: 1, out: [1] },
    { in: 128, out: [128, 1] },
    { in: 200, out: [200, 1] },
    { in: 32, out: [32] },
    { in: 500, out: [244, 3] },
    { in: 256, out: [128, 2] },
    { in: 700, out: [188, 5] },
    { in: 1024, out: [128, 8] },
    { in: 1025, out: [129, 8] },
    { in: 4048, out: [208, 31] },
    { in: 5050, out: [186, 39] },
    { in: 1000000, out: [192, 132, 61] },
    { in: 34951959, out: [151, 166, 213, 16] },
    { in: 2147483646, out: [254, 255, 255, 255, 7] },
    { in: 2147483647, out: [255, 255, 255, 255, 7] },
    { in: 2147483648, out: [128, 128, 128, 128, 8] },
    { in: 2147483700, out: [180, 128, 128, 128, 8] },
    { in: 4294967294, out: [254, 255, 255, 255, 15] },
    { in: 4294967295, out: [255, 255, 255, 255, 15] }
  ]
  tests.forEach(test => {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, test.in)
    const buffer = encoder.toUint8Array()
    t.assert(buffer.byteLength === test.out.length)
    t.assert(buffer.length > 0)
    for (let j = 0; j < buffer.length; j++) {
      t.assert(buffer[j] === test.out[j])
    }
  })
}

/**
 * @template T
 * @param {string} testname
 * @param {(encoder: encoding.Encoder, value: T) => void} write
 * @param {(decoder: decoding.Decoder) => T} read
 * @param {T} val
 * @param {boolean} doLog
 */
function test (testname, write, read, val, doLog = true) {
  const encoder = encoding.createEncoder()
  write(encoder, val)
  const buffer = encoder.toUint8Array()
  t.assert(buffer.length === encoder.length)
  const reader = decoding.createDecoder(buffer)
  const result = read(reader)
  const utf8ByteLength = string.utf8ByteLength(val + '')
  const binaryByteLength = encoder.length
  if (doLog) {
    t.describe(testname, ` utf8 encode: ${utf8ByteLength} bytes / binary encode: ${binaryByteLength} bytes`)
  }
  t.compare(val, result)
  return {
    utf8ByteLength,
    binaryByteLength
  }
}

/**
 * @param {string} s
 */
const testVarString = s => {
  const decoder = decoding.createDecoder(encoding.encode(encoder => { encoding.writeVarString(encoder, s) }))
  const result = decoding.readVarString(decoder)
  t.compareStrings(s, result)
}

export const testVerifyLen = () => {
  const encoder = encoding.createEncoder()
  const vLen = encoder.cbuf.length + 1
  const bufsLen = encoder.bufs.length
  // verifyLen function was inlined into writeInto. this tests the same behavior
  encoder.writeInto(vLen, () => {})
  t.assert(encoder.cbuf.length >= vLen)
  t.assert(encoder.bufs.length >= bufsLen)
  t.assert(encoder.length > 0)
}

export const testStringEncodingPerformanceNativeVsPolyfill = () => {
  const largeRepetitions = 20
  let bigstr = ''
  for (let i = 0; i < 10000; i++) {
    bigstr += i
  }

  const customTime = t.measureTime('large dataset: custom encoding', () => {
    const encoder = encoding.createEncoder()
    for (let i = 0; i < largeRepetitions; i++) {
      encoding._writeVarStringPolyfill(encoder, 'i')
      encoding._writeVarStringPolyfill(encoder, bigstr)
    }
  })
  const nativeTime = t.measureTime('large dataset: native encoding', () => {
    const encoder = encoding.createEncoder()
    for (let i = 0; i < largeRepetitions; i++) {
      encoding._writeVarStringNative(encoder, 'i')
      encoding._writeVarStringNative(encoder, bigstr)
    }
  })
  t.assert(nativeTime < customTime, 'We expect native encoding to be more performant for large data sets')

  const smallRepetitions = 100000
  const customTimeSmall = t.measureTime('small dataset: custom encoding', () => {
    const encoder = encoding.createEncoder()
    for (let i = 0; i < smallRepetitions; i++) {
      encoding._writeVarStringPolyfill(encoder, 'i')
      encoding._writeVarStringPolyfill(encoder, 'bb')
      encoding._writeVarStringPolyfill(encoder, 'ccc')
    }
  })
  const nativeTimeSmall = t.measureTime('small dataset: native encoding', () => {
    const encoder = encoding.createEncoder()
    for (let i = 0; i < smallRepetitions; i++) {
      encoding._writeVarStringNative(encoder, 'i')
      encoding._writeVarStringNative(encoder, 'bb')
      encoding._writeVarStringNative(encoder, 'ccc')
    }
  })
  console.log({ nativeTimeSmall, customTimeSmall })
  // @todo we should check that we use custom encoding for small datasets
  t.assert(nativeTimeSmall < customTimeSmall * 5, 'We expect native encoding to be not much worse than custom encoding for small data sets')
}

export const testDecodingPerformanceNativeVsPolyfill = () => {
  const iterationsSmall = 10000
  const iterationsLarge = 1000
  let bigstr = ''
  for (let i = 0; i < 10000; i++) {
    bigstr += i
  }
  const encoder = encoding.createEncoder()
  const encoderLarge = encoding.createEncoder()
  for (let i = 0; i < iterationsSmall; i++) {
    encoding.writeVarString(encoder, 'i')
    encoding.writeVarString(encoder, 'bb')
    encoding.writeVarString(encoder, 'ccc')
  }
  for (let i = 0; i < iterationsLarge; i++) {
    encoding.writeVarString(encoderLarge, bigstr)
  }
  const buf = encoder.toUint8Array()
  const bufLarge = encoderLarge.toUint8Array()

  const polyfillTimeSmall = t.measureTime('small dataset: polyfill encoding', () => {
    const decoder = decoding.createDecoder(buf)
    while (!decoder.isEmpty) {
      decoding._readVarStringPolyfill(decoder)
    }
  })

  const nativeTimeSmall = t.measureTime('small dataset: native encoding', () => {
    const decoder = decoding.createDecoder(buf)
    while (!decoder.isEmpty) {
      decoding._readVarStringNative(decoder)
    }
  })

  const polyfillTimeLarge = t.measureTime('large dataset: polyfill encoding', () => {
    const decoder = decoding.createDecoder(bufLarge)
    while (!decoder.isEmpty) {
      decoding._readVarStringPolyfill(decoder)
    }
  })

  const nativeTimeLarge = t.measureTime('large dataset: native encoding', () => {
    const decoder = decoding.createDecoder(bufLarge)
    while (!decoder.isEmpty) {
      decoding._readVarStringNative(decoder)
    }
  })

  console.log({ nativeTimeSmall, polyfillTimeSmall })
  t.assert(nativeTimeSmall < polyfillTimeSmall * 5, 'Small dataset: We expect native decoding to be not much worse than')
  t.assert(nativeTimeLarge < polyfillTimeLarge, 'Large dataset: We expect native decoding to be much better than polyfill decoding')
}

export const testStringDecodingPerformance = () => {
  // test if it is faster to read N single characters, or if it is faster to read N characters in one flush.
  // to make the comparison meaningful, we read read N characters in an Array
  const N = 2000000
  const durationSingleElements = t.measureTime('read / write single elements', () => {
    const encoder = encoding.createEncoder()
    t.measureTime('read / write single elements - write', () => {
      for (let i = 0; i < N; i++) {
        encoding.writeVarString(encoder, 'i')
      }
    })
    const decoder = decoding.createDecoder(encoder.toUint8Array())
    t.measureTime('read / write single elements - read', () => {
      const arr = []
      for (let i = 0; i < N; i++) {
        arr.push(decoding.readVarString(decoder))
      }
    })
  })

  const durationConcatElements = t.measureTime('read / write concatenated string', () => {
    let stringbuf = new Uint8Array()
    const encoder = encoding.createEncoder()
    const encoderLengths = encoding.createEncoder()
    t.measureTime('read / write concatenated string - write', () => {
      let s = ''
      for (let i = 0; i < N; i++) {
        s += 'i'
        encoding.writeVarUint(encoderLengths, 1) // we write a single char.
        if (i % 20 === 0) {
          encoding.writeVarString(encoder, s)
          s = ''
        }
      }
      encoding.writeVarString(encoder, s)
      stringbuf = encoder.toUint8Array()
    })
    const decoder = decoding.createDecoder(stringbuf)
    const decoderLengths = decoding.createDecoder(encoderLengths.toUint8Array())
    t.measureTime('read / write concatenated string - read', () => {
      const arr = []
      const concatS = decoding.readVarString(decoder)
      for (let i = 0; i < N; i++) {
        const len = decoding.readVarUint(decoderLengths)
        arr.push(concatS.slice(i, len)) // push using slice
      }
    })
  })
  t.assert(durationConcatElements < 2 * durationSingleElements, 'We expect that the second approach is faster. If this fails, our expectantion is not met in your javascript environment. Please report this issue.')
}

/**
 * @param {t.TestCase} _tc
 */
export const testAnyEncodeUnknowns = _tc => {
  const encoder = encoding.createEncoder()
  // @ts-ignore
  encoding.writeAny(encoder, Symbol('a'))
  encoding.writeAny(encoder, undefined)
  // @ts-ignore
  encoding.writeAny(encoder, () => {})
  const decoder = decoding.createDecoder(encoder.toUint8Array())
  t.assert(decoding.readAny(decoder) === undefined)
  t.assert(decoding.readAny(decoder) === undefined)
  t.assert(decoding.readAny(decoder) === undefined)
}

/**
 * writeAny must reject cyclic data and data that is nested deeper than 10000 levels (e.g. getters that create fresh
 * objects), instead of looping until the process runs out of memory.
 *
 * @param {t.TestCase} _tc
 */
export const testAnyEncodeRecursive = _tc => {
  /**
   * @param {any} data
   * @return {string|null} The error message, if writeAny throws
   */
  const writeAnyError = data => {
    try {
      encoding.writeAny(encoding.createEncoder(), data)
      return null
    } catch (e) {
      return /** @type {Error} */ (e).message
    }
  }
  const tooDeep = 'json is nested deeper than 10000 levels'
  const arrCycle = /** @type {any} */ ([])
  arrCycle.push(arrCycle)
  t.assert(writeAnyError(arrCycle) === 'cyclic json')
  const objCycle = /** @type {any} */ ({})
  objCycle.self = objCycle
  t.assert(writeAnyError(objCycle) === 'cyclic json')
  const a = /** @type {any} */ ([])
  const b = /** @type {any} */ ([])
  a.push(b)
  b.push(a)
  t.assert(writeAnyError(a) === 'cyclic json')
  // a cycle with an acyclic branch: the depth limit is reached inside the branch, the cycle is further up the path
  let chain = /** @type {any} */ ([])
  for (let i = 0; i < 100; i++) chain = [chain]
  const withChain = /** @type {any} */ ({ a: chain })
  withChain.b = withChain
  t.assert(writeAnyError(withChain) === 'cyclic json')
  // acyclic, but endlessly deep: every access of `next` creates a fresh object
  const mk = () => ({ get next () { return mk() } })
  t.assert(writeAnyError(mk()) === tooDeep)
  /**
   * @param {number} n
   */
  const nest = n => {
    let d = /** @type {any} */ (0)
    for (let i = 0; i < n; i++) d = [d]
    return d
  }
  t.assert(writeAnyError(nest(10001)) === tooDeep)
  const buf = encoding.encode(encoder => encoding.writeAny(encoder, nest(10000)))
  let decoded = decoding.readAny(decoding.createDecoder(buf))
  let depth = 0
  while (Array.isArray(decoded)) { depth++; decoded = decoded[0] }
  t.assert(depth === 10000 && decoded === 0)
}

/**
 * readAny accepts exactly the nesting depth that writeAny produces: 10000 levels, empty containers don't count.
 *
 * @param {t.TestCase} _tc
 */
export const testAnyDecodeDepth = _tc => {
  /**
   * @param {Array<number>} level bytes that open one level of nesting
   * @param {number} levels
   * @param {Array<number>} inner bytes of the innermost value
   * @return {string|null} The error message, if readAny throws
   */
  const readAnyError = (level, levels, inner) => {
    /**
     * @type {Array<number>}
     */
    const bytes = []
    for (let i = 0; i < levels; i++) bytes.push(...level)
    try {
      decoding.readAny(decoding.createDecoder(new Uint8Array([...bytes, ...inner])))
      return null
    } catch (e) {
      return /** @type {Error} */ (e).message
    }
  }
  const tooDeep = 'json is nested deeper than 10000 levels'
  const arr = [117, 1] // [ ... ]
  const obj = [118, 1, 1, 97] // { a: ... }
  t.assert(readAnyError(arr, 10000, [125, 0]) === null)
  t.assert(readAnyError(arr, 10001, [125, 0]) === tooDeep)
  t.assert(readAnyError(obj, 10000, [125, 0]) === null)
  t.assert(readAnyError(obj, 10001, [125, 0]) === tooDeep)
  // an empty container doesn't open a level - neither here nor in writeAny
  t.assert(readAnyError(arr, 10000, [117, 0]) === null)
  let deepest = /** @type {any} */ ([])
  for (let i = 0; i < 10000; i++) deepest = [deepest]
  let decoded = decoding.readAny(decoding.createDecoder(encoding.encode(encoder => encoding.writeAny(encoder, deepest))))
  let depth = 0
  while (decoded.length > 0) { depth++; decoded = decoded[0] }
  t.assert(depth === 10000)
}

/**
 * Decoders process untrusted input: reading past the end must throw instead of returning garbage (undefined / 0 /
 * NaN), decoding truncated data silently, or looping forever.
 *
 * @param {t.TestCase} _tc
 */
export const testDecoderReadPastEnd = _tc => {
  /**
   * @param {Array<number>} bytes
   */
  const dec = bytes => decoding.createDecoder(new Uint8Array(bytes))
  const decoder = dec([1])
  t.assert(decoding.readUint8(decoder) === 1 && decoder.isEmpty)
  t.fails(() => decoding.readUint8(decoder))
  t.fails(() => decoding.readVarInt(dec([])))
  t.fails(() => decoding.readVarUint(dec([128])))
  t.fails(() => decoding.readUint16(dec([1])))
  t.fails(() => decoding.readUint32(dec([1, 2, 3])))
  t.fails(() => decoding.readVarString(dec([3, 97])))
  // truncated any-encoded {a: <int>}: the int is missing
  t.fails(() => decoding.readAny(dec([118, 1, 1, 97, 125])))
  // terminated string without terminator
  t.fails(() => decoding.readTerminatedString(dec([65])))
  // rle: the value reader runs past the end
  t.fails(() => decoding.createRleDecoder(new Uint8Array([]), decoding.readUint8).readValue())
  t.fails(() => decoding.createRleDecoder(new Uint8Array([5]), decoding.readUint16).readValue())
  t.fails(() => decoding.createRleIntDiffDecoder(new Uint8Array([]), 0).readInt())
  // reading more values than were written
  const uintOpt = encoding.createUintOptRleEncoder()
  uintOpt.writeUint(7)
  const uintOptDecoder = decoding.createUintOptRleDecoder(uintOpt.toUint8Array())
  t.assert(uintOptDecoder.readUint() === 7)
  t.fails(() => uintOptDecoder.readUint())
  const incUintOpt = encoding.createIncUintOptRleEncoder()
  incUintOpt.writeUint(7)
  incUintOpt.writeUint(8)
  const incUintOptDecoder = decoding.createIncUintOptRleDecoder(incUintOpt.toUint8Array())
  t.assert(incUintOptDecoder.readUint() === 7 && incUintOptDecoder.readUint() === 8)
  t.fails(() => incUintOptDecoder.readUint())
  const intDiffOpt = encoding.createIntDiffOptRleEncoder()
  intDiffOpt.writeInt(7)
  const intDiffOptDecoder = decoding.createIntDiffOptRleDecoder(intDiffOpt.toUint8Array())
  t.assert(intDiffOptDecoder.readInt() === 7)
  t.fails(() => intDiffOptDecoder.readInt())
  const intDiff = encoding.createIntDiffEncoder(0)
  intDiff.writeInt(7)
  const intDiffDecoder = decoding.createIntDiffDecoder(intDiff.toUint8Array(), 0)
  t.assert(intDiffDecoder.readInt() === 7)
  t.fails(() => intDiffDecoder.readInt())
  // the rle encoders write the count of the last run
  const rle = encoding.createRleEncoder(encoding.writeUint8)
  rle.writeValue(1)
  rle.writeValue(1)
  rle.writeValue(1)
  const rleDecoder = decoding.createRleDecoder(rle.toUint8Array(), decoding.readUint8)
  t.assert(rleDecoder.readValue() === 1 && rleDecoder.readValue() === 1 && rleDecoder.readValue() === 1)
  t.fails(() => rleDecoder.readValue())
  const rleIntDiff = encoding.createRleIntDiffEncoder(0)
  rleIntDiff.writeInt(3)
  rleIntDiff.writeInt(3)
  const rleIntDiffDecoder = decoding.createRleIntDiffDecoder(rleIntDiff.toUint8Array(), 0)
  t.assert(rleIntDiffDecoder.readInt() === 3 && rleIntDiffDecoder.readInt() === 3)
  t.fails(() => rleIntDiffDecoder.readInt())
  // lib0 v0.2 didn't write the count of the last run: the last value repeats forever
  const legacyRleDecoder = decoding.createRleDecoder(new Uint8Array([1]), decoding.readUint8)
  const legacyRleIntDiffDecoder = decoding.createRleIntDiffDecoder(new Uint8Array([3]), 0)
  for (let i = 0; i < 5; i++) {
    t.assert(legacyRleDecoder.readValue() === 1 && legacyRleIntDiffDecoder.readInt() === 3)
  }
  // string lengths that run past the concatenated strings
  const strEncoder = encoding.createEncoder()
  encoding.writeVarString(strEncoder, 'ab')
  encoding.writeVarInt(strEncoder, 3)
  t.fails(() => decoding.createStringDecoder(strEncoder.toUint8Array()).readString())
  // reading more strings than were written
  const stringEncoder = encoding.createStringEncoder()
  stringEncoder.writeString('ab')
  const stringDecoder = decoding.createStringDecoder(stringEncoder.toUint8Array())
  t.assert(stringDecoder.readString() === 'ab')
  t.fails(() => stringDecoder.readString())
}

/**
 * Varints hold at most 53 bits (`Number.MAX_SAFE_INTEGER`). Longer data must throw instead of decoding to an
 * imprecise number or NaN, which might be used as a length.
 *
 * @param {t.TestCase} _tc
 */
export const testVarIntOutOfRange = _tc => {
  /**
   * @param {Array<number>} bytes
   */
  const dec = bytes => decoding.createDecoder(new Uint8Array(bytes))
  // the largest accepted values
  t.assert(decoding.readVarUint(dec([255, 255, 255, 255, 255, 255, 255, 15])) === number.MAX_SAFE_INTEGER)
  t.assert(decoding.readVarInt(dec([191, 255, 255, 255, 255, 255, 255, 31])) === number.MAX_SAFE_INTEGER)
  t.assert(decoding.readVarInt(dec([255, 255, 255, 255, 255, 255, 255, 31])) === number.MIN_SAFE_INTEGER)
  // 2^53
  t.fails(() => decoding.readVarUint(dec([128, 128, 128, 128, 128, 128, 128, 16])))
  t.fails(() => decoding.readVarInt(dec([128, 128, 128, 128, 128, 128, 128, 32])))
  t.fails(() => decoding.readVarUint(decoding.createDecoder(encoding.encode(encoder => encoding.writeVarUint(encoder, 2 ** 53)))))
  t.fails(() => decoding.readVarInt(decoding.createDecoder(encoding.encode(encoder => encoding.writeVarInt(encoder, -(2 ** 53))))))
  // the 8th byte sets the continue flag
  t.fails(() => decoding.readVarUint(dec([128, 128, 128, 128, 128, 128, 128, 128, 0])))
  t.fails(() => decoding.readVarInt(dec([128, 128, 128, 128, 128, 128, 128, 128, 0])))
  // many continuation bytes (decoded as NaN before)
  const zeros = new Array(200).fill(128).concat([1])
  t.fails(() => decoding.readVarUint(dec(zeros)))
  t.fails(() => decoding.readVarInt(dec(zeros)))
  t.fails(() => decoding.readAny(dec([117, ...zeros])))
}

/**
 * `__proto__` is neither written nor read: assigning it would replace the prototype of the decoded object.
 *
 * @param {t.TestCase} _tc
 */
export const testAnyIgnoresProto = _tc => {
  // JSON.parse creates own `__proto__` properties
  const val = JSON.parse('{"a":1,"__proto__":{"polluted":true},"b":[{"__proto__":2}]}')
  const buf = encoding.encode(encoder => encoding.writeAny(encoder, val))
  t.compare(buf, encoding.encode(encoder => encoding.writeAny(encoder, { a: 1, b: [{}] })))
  // crafted data with a `__proto__` entry whose value is an object
  const encoder = encoding.createEncoder()
  encoder.write(118)
  encoding.writeVarUint(encoder, 2)
  encoding.writeVarString(encoder, '__proto__')
  encoding.writeAny(encoder, { polluted: true })
  encoding.writeVarString(encoder, 'a')
  encoding.writeAny(encoder, 1)
  const decoded = decoding.readAny(decoding.createDecoder(encoder.toUint8Array()))
  t.assert(Object.getPrototypeOf(decoded) === Object.prototype && decoded.polluted === undefined)
  t.compare(Object.keys(decoded), ['a'])
  t.assert(decoded.a === 1)
}

/**
 * @param {t.TestCase} _tc
 */
export const testDataView = _tc => {
  const buf = encoding.encode(encoder => {
    encoding.writeVarUint(encoder, 7)
    encoding.writeOnDataView(encoder, 4, dview => dview.setFloat32(0, 1.5))
  })
  const decoder = decoding.createDecoder(buf)
  t.assert(decoding.readVarUint(decoder) === 7)
  t.assert(decoding.readFromDataView(decoder, 4, (dview, len) => len === 4 && dview.byteLength === 4 ? dview.getFloat32(0) : -1) === 1.5)
  t.assert(decoder.isEmpty)
}

/**
 * @param {t.TestCase} _tc
 */
export const testAnyEncodeDate = _tc => {
  test('Encode current date', encoding.writeAny, decoding.readAny, new Date().getTime())
}

/**
 * @param {t.TestCase} _tc
 */
export const testEncodeMax32bitUint = _tc => {
  test('max 32bit uint', encoding.writeVarUint, decoding.readVarUint, binary.BITS32)
}

/**
 * @param {t.TestCase} _tc
 */
export const testVarUintEncoding = _tc => {
  test('varUint 1 byte', encoding.writeVarUint, decoding.readVarUint, 42)
  test('varUint 2 bytes', encoding.writeVarUint, decoding.readVarUint, 1 << 9 | 3)
  test('varUint 3 bytes', encoding.writeVarUint, decoding.readVarUint, 1 << 17 | 1 << 9 | 3)
  test('varUint 4 bytes', encoding.writeVarUint, decoding.readVarUint, 1 << 25 | 1 << 17 | 1 << 9 | 3)
  test('varUint of 2839012934', encoding.writeVarUint, decoding.readVarUint, 2839012934)
  test('varUint of 2^53', encoding.writeVarUint, decoding.readVarUint, number.MAX_SAFE_INTEGER)
}

/**
 * @param {t.TestCase} _tc
 */
export const testVarIntEncoding = _tc => {
  test('varInt 1 byte', encoding.writeVarInt, decoding.readVarInt, -42)
  test('varInt 2 bytes', encoding.writeVarInt, decoding.readVarInt, -(1 << 9 | 3))
  test('varInt 3 bytes', encoding.writeVarInt, decoding.readVarInt, -(1 << 17 | 1 << 9 | 3))
  test('varInt 4 bytes', encoding.writeVarInt, decoding.readVarInt, -(1 << 25 | 1 << 17 | 1 << 9 | 3))
  test('varInt of -691529286', encoding.writeVarInt, decoding.readVarInt, -(691529286))
  test('varInt of 2^53', encoding.writeVarInt, decoding.readVarInt, number.MAX_SAFE_INTEGER)
  test('varInt of -2^53', encoding.writeVarInt, decoding.readVarInt, number.MIN_SAFE_INTEGER)
}

/**
 * @param {t.TestCase} tc
 */
export const testRepeatVarUintEncoding = tc => {
  const n = prng.uint32(tc.prng, 0, (1 << 28) - 1)
  test(`varUint of ${n}`, encoding.writeVarUint, decoding.readVarUint, n, false)
}

/**
 * @param {t.TestCase} tc
 */
export const testRepeatVarUintEncoding53bit = tc => {
  const n = prng.uint53(tc.prng, 0, number.MAX_SAFE_INTEGER)
  test(`varUint of ${n}`, encoding.writeVarUint, decoding.readVarUint, n, false)
}

/**
 * @param {t.TestCase} tc
 */
export const testRepeatVarIntEncoding = tc => {
  const n = prng.int32(tc.prng, number.LOWEST_INT32, binary.BITS32)
  test(`varInt of ${n}`, encoding.writeVarInt, decoding.readVarInt, n, false)
}

/**
 * @param {t.TestCase} tc
 */
export const testRepeatVarIntEncoding53bit = tc => {
  const n = prng.int32(tc.prng, number.MIN_SAFE_INTEGER, number.MAX_SAFE_INTEGER)
  test(`varInt of ${n}`, encoding.writeVarInt, decoding.readVarInt, n, false)
}

/**
 * @param {t.TestCase} tc
 */
export const testRepeanntAnyEncoding = tc => {
  const n = genAny(tc.prng)
  test('any encoding', encoding.writeAny, decoding.readAny, n, false)
}

/**
 * @param {t.TestCase} tc
 */
export const testAnyVsJsonEncoding = tc => {
  const n = Array.from({ length: 5000 }).map(() => genAny(tc.prng, 5, true))
  t.measureTime('lib0 any encoding', () => {
    const encoder = encoding.createEncoder()
    encoding.writeAny(encoder, n)
    const buffer = encoder.toUint8Array()
    t.info('buffer length is ' + buffer.length)
    decoding.readAny(decoding.createDecoder(buffer))
  })
  t.measureTime('JSON.stringify encoding', () => {
    const encoder = encoding.createEncoder()
    encoding.writeVarString(encoder, JSON.stringify(n))
    const buffer = encoder.toUint8Array()
    t.info('buffer length is ' + buffer.length)
    JSON.parse(decoding.readVarString(decoding.createDecoder(buffer)))
  })
}

/**
 * @param {t.TestCase} _tc
 */
export const testStringEncoding = _tc => {
  testVarString('hello')
  testVarString('test!')
  testVarString('☺☺☺')
  testVarString('')
  testVarString('1234')
  testVarString('쾟')
  testVarString('龟') // surrogate length 3
  testVarString('😝') // surrogate length 4
}

/**
 * @param {t.TestCase} tc
 */
export const testRepeatStringEncoding = tc =>
  testVarString(prng.utf16String(tc.prng))

/**
 * @param {t.TestCase} _tc
 */
export const testSetMethods = _tc => {
  const encoder = encoding.createEncoder()
  encoding.writeUint8(encoder, 1)
  encoding.writeUint16(encoder, 33)
  encoding.writeUint32(encoder, 29329)
  encoding.setUint8(encoder, 0, 8)
  encoding.setUint16(encoder, 1, 16)
  encoding.setUint32(encoder, 3, 32)
  const buf = encoder.toUint8Array()
  const decoder = decoding.createDecoder(buf)
  t.assert(decoding.readUint8(decoder) === 8)
  t.assert(decoding.readUint16(decoder) === 16)
  t.assert(decoding.readUint32(decoder) === 32)
  t.assert(decoder.isEmpty)
}

const defLen = 1000
const loops = 10000

/**
 * @param {any} a
 * @param {any} b
 * @return {boolean}
 */
const strictComparison = (a, b) => a === b

/**
 * @typedef {Object} EncodingPair
 * @property {(decoder: decoding.Decoder) => any} EncodingPair.read
 * @property {(encoder: encoding.Encoder, value: any) => void} EncodingPair.write
 * @property {(gen: prng.PRNG) => any} EncodingPair.gen
 * @property {(a: any, b: any) => boolean} EncodingPair.compare
 * @property {string} name
 */

/**
 * @template T
 * @type {Array<EncodingPair>}
 */
const encodingPairs = [
  { name: 'uint8Array', read: decoder => decoding.readUint8Array(decoder, defLen), write: encoding.writeUint8Array, gen: gen => prng.uint8Array(gen, defLen), compare: t.compare },
  { name: 'varUint8Array', read: decoding.readVarUint8Array, write: encoding.writeVarUint8Array, gen: gen => prng.uint8Array(gen, prng.uint32(gen, 0, defLen)), compare: t.compare },
  { name: 'uint8', read: decoding.readUint8, write: encoding.writeUint8, gen: gen => prng.uint32(gen, 0, binary.BITS8), compare: strictComparison },
  { name: 'uint16', read: decoding.readUint16, write: encoding.writeUint16, gen: gen => prng.uint32(gen, 0, binary.BITS16), compare: strictComparison },
  { name: 'uint32', read: decoding.readUint32, write: encoding.writeUint32, gen: gen => prng.uint32(gen, 0, binary.BITS32), compare: strictComparison },
  { name: 'uint32bigEndian', read: decoding.readUint32BigEndian, write: encoding.writeUint32BigEndian, gen: gen => prng.uint32(gen, 0, binary.BITS32), compare: strictComparison },
  { name: 'varString', read: decoding.readVarString, write: encoding.writeVarString, gen: gen => prng.utf16String(gen, prng.uint32(gen, 0, defLen)), compare: strictComparison },
  { name: 'varUint', read: decoding.readVarUint, write: encoding.writeVarUint, gen: gen => prng.uint53(gen, 0, number.MAX_SAFE_INTEGER), compare: strictComparison },
  { name: 'varInt', read: decoding.readVarInt, write: encoding.writeVarInt, gen: gen => prng.int53(gen, number.MIN_SAFE_INTEGER, number.MAX_SAFE_INTEGER), compare: strictComparison },
  { name: 'Any', read: decoding.readAny, write: encoding.writeAny, gen: genAny, compare: t.compare }
]

/**
 * @param {t.TestCase} tc
 */
export const testRepeatRandomWrites = tc => {
  t.describe(`Writing ${loops} random values`, `defLen=${defLen}`)
  const gen = tc.prng
  /**
   * @type {any}
   */
  const ops = []
  const encoder = encoding.createEncoder()
  for (let i = 0; i < 10000; i++) {
    const pair = prng.oneOf(gen, encodingPairs)
    const val = pair.gen(gen)
    pair.write(encoder, val)
    ops.push({
      compare: pair.compare,
      read: pair.read,
      val,
      name: pair.name
    })
  }
  const tailData = prng.uint8Array(gen, prng.int32(gen, 0, defLen))
  encoding.writeUint8Array(encoder, tailData)
  const buf = encoder.toUint8Array()
  const decoder = decoding.createDecoder(buf)
  t.assert(encoder.length === buf.byteLength)
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i]
    const val = o.read(decoder)
    t.assert(o.compare(val, o.val), o.name)
  }
  t.compare(tailData, decoding.readTailAsUint8Array(decoder))
}

/**
 * @param {t.TestCase} _tc
 */
export const testWriteUint8ArrayOverflow = _tc => {
  const encoder = encoding.createEncoder()
  const initialLen = encoder.cbuf.byteLength
  const buf = buffer.createUint8ArrayFromLen(initialLen * 4)
  for (let i = 0; i < buf.length; i++) {
    buf[i] = i
  }
  encoding.writeUint8Array(encoder, buf)
  encoder.write(42)
  const res = encoder.toUint8Array()
  t.assert(res.length === initialLen * 4 + 1)
  for (let i = 0; i < buf.length - 1; i++) {
    t.assert(res[i] === (i % 256))
  }
  t.assert(res[initialLen * 4] === 42)
}

/**
 * @param {t.TestCase} _tc
 */
export const testSetOnOverflow = _tc => {
  const encoder = encoding.createEncoder()
  const initialLen = encoder.cbuf.byteLength
  encoder.cpos = initialLen - 2
  encoding.writeUint32(encoder, binary.BITS32)
  const buf = encoder.toUint8Array()
  t.assert(encoder.length === initialLen + 2)
  const decoder = decoding.createDecoder(buf)
  const space = buffer.createUint8ArrayFromArrayBuffer(decoding.readUint8Array(decoder, initialLen - 2).buffer)
  for (let i = 0; i < initialLen - 2; i++) {
    t.assert(space[i] === 0)
  }
  t.assert(!decoder.isEmpty)
  t.assert(binary.BITS32 === decoding.readUint32(decoder))
  t.assert(decoder.isEmpty)
  encoding.setUint8(encoder, 5, binary.BITS8)
  encoding.setUint8(encoder, initialLen + 1, 7)
  const buf2 = encoder.toUint8Array()
  t.assert(buf2[5] === binary.BITS8)
  t.assert(buf[5] === 0, 'old buffer is not affected')
  t.assert(buf2[initialLen + 1] === 7)
}

/**
 * @param {t.TestCase} _tc
 */
export const testCloneDecoder = _tc => {
  const encoder = encoding.createEncoder()
  encoding.writeUint8(encoder, 12132)
  encoding.writeVarUint(encoder, 329840128734)
  encoding.writeVarString(encoder, 'dtrnuiaednudiaendturinaedt nduiaen dturinaed ')
  const buf = encoder.toUint8Array()
  const decoder = decoding.createDecoder(buf)
  decoder.read() // skipping a byte
  const decoder2 = decoder.clone()
  const payload1 = decoding.readTailAsUint8Array(decoder)
  const payload2 = decoding.readTailAsUint8Array(decoder2)
  t.compare(payload1, payload2)
}

/**
 * @param {t.TestCase} _tc
 */
export const testWriteBinaryEncoder = _tc => {
  const encoder = encoding.createEncoder()
  encoding.writeUint16(encoder, 4)
  const encoder2 = encoding.createEncoder()
  encoding.writeVarUint(encoder2, 143095)
  encoding.writeBinaryEncoder(encoder2, encoder)
  const buf = encoder2.toUint8Array()
  const decoder = decoding.createDecoder(buf)
  t.assert(decoding.readVarUint(decoder) === 143095)
  t.assert(decoding.readUint16(decoder) === 4)
}

/**
 * @param {t.TestCase} tc
 */
export const testOverflowStringDecoding = tc => {
  const gen = tc.prng
  const encoder = encoding.createEncoder()
  let longStr = ''
  while (longStr.length < 11000) {
    longStr += prng.utf16String(gen, 100000)
  }
  encoding.writeVarString(encoder, longStr)
  const buf = encoder.toUint8Array()
  const decoder = decoding.createDecoder(buf)
  t.assert(longStr === decoding.readVarString(decoder))
}

/**
 * @param {t.TestCase} _tc
 */
export const testRleEncoder = _tc => {
  const N = 100
  const encoder = encoding.createRleEncoder(encoding.writeVarUint)
  for (let i = 0; i < N; i++) {
    encoder.writeValue(i)
    for (let j = 0; j < i; j++) { // write additional i times
      encoder.writeValue(i)
    }
  }
  const decoder = decoding.createRleDecoder(encoder.toUint8Array(), decoding.readVarUint)
  for (let i = 0; i < N; i++) {
    t.assert(i === decoder.readValue())
    for (let j = 0; j < i; j++) { // read additional i times
      t.assert(i === decoder.readValue())
    }
  }
}

/**
 * @param {t.TestCase} _tc
 */
export const testRleIntDiffEncoder = _tc => {
  const N = 100
  const encoder = encoding.createRleIntDiffEncoder(0)
  for (let i = -N; i < N; i++) {
    encoder.writeInt(i)
    for (let j = 0; j < i; j++) { // write additional i times
      encoder.writeInt(i)
    }
  }
  const decoder = decoding.createRleIntDiffDecoder(encoder.toUint8Array(), 0)
  for (let i = -N; i < N; i++) {
    t.assert(i === decoder.readInt())
    for (let j = 0; j < i; j++) { // read additional i times
      t.assert(i === decoder.readInt())
    }
  }
}

/**
 * @param {t.TestCase} _tc
 */
export const testUintOptRleEncoder = _tc => {
  const N = 100
  const encoder = encoding.createUintOptRleEncoder()
  for (let i = 0; i < N; i++) {
    encoder.writeUint(i)
    for (let j = 0; j < i; j++) { // write additional i times
      encoder.writeUint(i)
    }
  }
  const decoder = decoding.createUintOptRleDecoder(encoder.toUint8Array())
  for (let i = 0; i < N; i++) {
    t.assert(i === decoder.readUint())
    for (let j = 0; j < i; j++) { // read additional i times
      t.assert(i === decoder.readUint())
    }
  }
}

/**
 * @param {t.TestCase} _tc
 */
export const testIncUintOptRleEncoder = _tc => {
  const N = 100
  const encoder = encoding.createIncUintOptRleEncoder()
  for (let i = 0; i < N; i++) {
    encoder.writeUint(i)
    for (let j = 0; j < i; j++) { // write additional i times
      encoder.writeUint(i)
    }
  }
  const decoder = decoding.createIncUintOptRleDecoder(encoder.toUint8Array())
  for (let i = 0; i < N; i++) {
    t.assert(i === decoder.readUint())
    for (let j = 0; j < i; j++) { // read additional i times
      t.assert(i === decoder.readUint())
    }
  }
}

/**
 * @param {t.TestCase} _tc
 */
export const testIntDiffRleEncoder = _tc => {
  const N = 100
  const encoder = encoding.createIntDiffOptRleEncoder()
  for (let i = -N; i < N; i++) {
    encoder.writeInt(i)
    for (let j = 0; j < i; j++) { // write additional i times
      encoder.writeInt(i)
    }
  }
  const decoder = decoding.createIntDiffOptRleDecoder(encoder.toUint8Array())
  for (let i = -N; i < N; i++) {
    t.assert(i === decoder.readInt())
    for (let j = 0; j < i; j++) { // read additional i times
      t.assert(i === decoder.readInt())
    }
  }
}

/**
 * @param {t.TestCase} tc
 */
export const testIntEncoders = tc => {
  const arrLen = 10000
  const gen = tc.prng
  /**
   * @type {Array<number>}
   */
  const vals = []
  for (let i = 0; i < arrLen; i++) {
    if (prng.bool(gen)) {
      // diffs stay below 2^52, the limit of IntDiffOptRleEncoder
      vals.push(prng.int53(gen, math.floor(number.MIN_SAFE_INTEGER / 4), math.floor(number.MAX_SAFE_INTEGER / 4)))
    } else {
      vals.push(prng.int32(gen, -10, 10))
    }
  }
  const intEncoders = [
    { encoder: encoding.createIntDiffOptRleEncoder(), read: /** @param {{ toUint8Array: ()=>Uint8Array<ArrayBuffer> }} encoder */ encoder => decoding.createIntDiffOptRleDecoder(encoder.toUint8Array()) },
    { encoder: encoding.createIntDiffEncoder(0), read: /** @param {{ toUint8Array: ()=>Uint8Array<ArrayBuffer> }} encoder */ encoder => decoding.createIntDiffDecoder(encoder.toUint8Array(), 0) },
    { encoder: encoding.createIntDiffEncoder(42), read: /** @param {{ toUint8Array: ()=>Uint8Array<ArrayBuffer> }} encoder */ encoder => decoding.createIntDiffDecoder(encoder.toUint8Array(), 42) },
    { encoder: encoding.createRleIntDiffEncoder(0), read: /** @param {{ toUint8Array: ()=>Uint8Array<ArrayBuffer> }} encoder */ encoder => decoding.createRleIntDiffDecoder(encoder.toUint8Array(), 0) }
  ]
  intEncoders.forEach(({ encoder, read }) => {
    vals.forEach(v => encoder.writeInt(v))
    /**
     * @type {Array<number>}
     */
    const readVals = []
    const dec = read(encoder)
    for (let i = 0; i < arrLen; i++) {
      readVals.push(dec.readInt())
    }
    t.compare(vals, readVals)
  })
}

/**
 * @param {t.TestCase} _tc
 */
export const testIntDiffEncoder = _tc => {
  const N = 100
  const encoder = encoding.createIntDiffEncoder(0)
  for (let i = -N; i < N; i++) {
    encoder.writeInt(i)
  }
  const decoder = decoding.createIntDiffDecoder(encoder.toUint8Array(), 0)
  for (let i = -N; i < N; i++) {
    t.assert(i === decoder.readInt())
  }
}

/**
 * @param {t.TestCase} tc
 */
export const testStringDecoder = tc => {
  const gen = tc.prng
  const N = 1000
  const words = []
  for (let i = 0; i < N; i++) {
    words.push(prng.utf16String(gen))
    if (i % 100 === 0) {
      const char = prng.char(gen).slice(0, 1)
      words.push(char)
      words.push(char)
    }
    if (i % 107 === 0) {
      words.push(prng.word(gen, 3000, 8000))
    }
  }
  const encoder = encoding.createStringEncoder()
  for (let i = 0; i < words.length; i++) {
    encoder.writeString(words[i])
  }
  const decoder = decoding.createStringDecoder(encoder.toUint8Array())
  for (let i = 0; i < words.length; i++) {
    t.assert(decoder.readString() === words[i])
  }
}

/**
 * @param {t.TestCase} tc
 */
export const testLargeNumberEncoding = tc => {
  const encoder = encoding.createEncoder()
  const num1 = -2.2062063918362897e+50
  const num2 = BigInt(prng.int53(tc.prng, number.MIN_SAFE_INTEGER, number.MAX_SAFE_INTEGER))
  const num3 = BigInt(prng.uint53(tc.prng, 0, number.MAX_SAFE_INTEGER))
  const num4 = prng.real53(tc.prng)
  const num5 = 0.5
  encoding.writeAny(encoder, num1)
  encoding.writeBigInt64(encoder, num2)
  encoding.writeBigUint64(encoder, num3)
  encoding.writeFloat64(encoder, num4)
  encoding.writeFloat32(encoder, num5)
  const decoder = decoding.createDecoder(encoder.toUint8Array())
  const readNum1 = decoding.readAny(decoder)
  t.assert(readNum1 === num1)
  const readNum2 = decoding.readBigInt64(decoder)
  t.assert(readNum2 === num2)
  const readNum3 = decoding.readBigUint64(decoder)
  t.assert(readNum3 === num3)
  const readNum4 = decoding.readFloat64(decoder)
  t.assert(readNum4 === num4)
  const readNum5 = decoding.readFloat32(decoder)
  t.assert(readNum5 === num5)
}

/**
 * @param {t.TestCase} _tc
 */
export const testInvalidVarIntEncoding = _tc => {
  const encoded = new Uint8Array(1)
  encoded[0] = 255
  const decoder = decoding.createDecoder(encoded)
  t.fails(() => {
    decoding.readVarInt(decoder)
  })
  decoder.pos = 0
  t.fails(() => {
    decoding.readVarUint(decoder)
  })
}

/**
 * @param {t.TestCase} _tc
 */
export const testTerminatedEncodering = _tc => {
  const str1 = 'basic test'
  const str2 = 'hello\0world' // can handle escaped sequences in string
  const buf1 = new Uint8Array([0, 1, 2, 255, 4, 5])
  const buf2 = new Uint8Array([255, 255, 0, 0, 0, 1, 0, 0])
  const encoder = encoding.createEncoder()
  encoding.writeTerminatedString(encoder, str1)
  encoding.writeTerminatedString(encoder, str2)
  encoding.writeTerminatedUint8Array(encoder, buf1)
  encoding.writeTerminatedUint8Array(encoder, buf2)
  const decoder = decoding.createDecoder(encoder.toUint8Array())
  const readStr1 = decoding.readTerminatedString(decoder)
  const readStr2 = decoding.readTerminatedString(decoder)
  const readBuf1 = decoding.readTerminatedUint8Array(decoder)
  const readBuf2 = decoding.readTerminatedUint8Array(decoder)
  t.assert(readStr1 === str1)
  t.assert(readStr2 === str2)
  t.compare(readBuf1, buf1)
  t.compare(readBuf2, buf2)
}
