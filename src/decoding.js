/**
 * Efficient schema-less binary decoding with support for variable length encoding.
 *
 * Use [lib0/decoding] with [lib0/encoding]. Every encoding function has a corresponding decoding function.
 *
 * Encodes numbers in little-endian order (least to most significant byte order)
 * and is compatible with Golang's binary encoding (https://golang.org/pkg/encoding/binary/)
 * which is also used in Protocol Buffers.
 *
 * ```js
 * // encoding step
 * const encoder = encoding.createEncoder()
 * encoding.writeVarUint(encoder, 256)
 * encoding.writeVarString(encoder, 'Hello world!')
 * const buf = encoder.toUint8Array()
 * ```
 *
 * ```js
 * // decoding step
 * const decoder = decoding.createDecoder(buf)
 * decoding.readVarUint(decoder) // => 256
 * decoding.readVarString(decoder) // => 'Hello world!'
 * decoder.isEmpty // => true - all data is read
 * ```
 *
 * Security: Decoders process untrusted input, and `decoder.arr` may be a view on a larger (possibly pooled) ArrayBuffer.
 * Never create views via `new Uint8Array(arr.buffer, ..)` / `new DataView(arr.buffer, ..)`; read through
 * `decoder.readFrom`, which throws on out-of-bounds access instead of exposing foreign memory.
 *
 * @module decoding
 */

import * as binary from './binary.js'
import * as math from './math.js'
import * as string from './string.js'
import * as error from './error.js'
import * as encoding from './encoding.js'

const errorUnexpectedEndOfArray = error.create('Unexpected end of array')
const errorIntegerOutOfRange = error.create('Integer out of Range')
/**
 * Same limit as `encoding.writeAny`, which can't write deeper data.
 */
const maxAnyDepth = 10000
const errorNestedTooDeep = error.create(`json is nested deeper than ${maxAnyDepth} levels`)

/**
 * Decoders process untrusted input. Implementations must throw instead of reading past the end of their data:
 * - `read` must throw if no byte is left.
 * - Security: `readFrom` must throw if fewer than `len` bytes are left, so `h` never sees memory outside of the
 *   decoder's data.
 *
 * @typedef {object} AbstractDecoder
 * @property {boolean} isEmpty
 * @property {()=>number} read
 * @property {<T>(len:number,h:(buf:ArrayBuffer,start:number,len:number)=>T)=>T} readFrom
 */

/**
 * A Decoder handles the decoding of an Uint8Array.
 * @implements AbstractDecoder
 */
export class Decoder {
  /**
   * @param {Uint8Array<ArrayBuffer>} uint8Array Binary data to decode
   */
  constructor (uint8Array) {
    /**
     * Decoding target.
     *
     * @type {Uint8Array<ArrayBuffer>}
     */
    this.arr = uint8Array
    /**
     * Current decoding position.
     *
     * @type {number}
     */
    this.pos = 0
  }

  get isEmpty () {
    return this.pos >= this.arr.length
  }

  /**
   * Read a single byte. Throws if no byte is left.
   *
   * @return {number}
   */
  read () {
    // Out-of-bounds reads (also NaN or negative positions) yield undefined. Checking the result is faster than an
    // explicit bounds check, because V8 bounds-checks the typed array access anyway.
    const b = this.arr[this.pos++]
    if (b === undefined) {
      throw errorUnexpectedEndOfArray
    }
    return b
  }

  /**
   * Read a slice of data directly from a buffer. Throws if fewer than `len` bytes are left.
   *
   * Security: `this.arr` may be a view on a larger (possibly pooled) ArrayBuffer. The bounds check guarantees that `h`
   * never sees memory outside of `this.arr`.
   *
   * @template T
   * @param {number} len
   * @param {(buf:ArrayBuffer,start:number,len:number)=>T} h
   * @return {T}
   */
  readFrom (len, h) {
    // positive form: NaN / undefined fail every comparison and must not pass the check
    if (!(this.pos >= 0 && len >= 0 && this.pos + len <= this.arr.length)) {
      throw errorUnexpectedEndOfArray
    }
    const res = h(this.arr.buffer, this.pos + this.arr.byteOffset, len)
    this.pos += len
    return res
  }

  /**
   * Clone decoder instance.
   * Optionally set a new position parameter.
   *
   * @param {number} [newPos] Defaults to current position
   * @return {Decoder} A clone of `decoder`
   */
  clone (newPos = this.pos) {
    const decoder = createDecoder(this.arr)
    decoder.pos = newPos
    return decoder
  }
}

/**
 * @function
 * @param {Uint8Array<ArrayBuffer>} uint8Array
 * @return {Decoder}
 */
/* @__NO_SIDE_EFFECTS__ */
export const createDecoder = uint8Array => new Decoder(uint8Array)

/**
 * Create an Uint8Array view of the next `len` bytes and advance the position by `len`.
 *
 * Important: The Uint8Array still points to the underlying ArrayBuffer. Make sure to discard the result as soon as possible to prevent any memory leaks.
 *
 * @function
 * @param {AbstractDecoder} decoder The decoder instance
 * @param {number} len The length of bytes to read
 * @return {Uint8Array<ArrayBuffer>}
 */
export const readUint8Array = (decoder, len) => decoder.readFrom(len, createUint8ArrayView)

/**
 * Module-level handler: passing a fresh closure to `readFrom` would allocate on every call.
 *
 * @param {ArrayBuffer} buf
 * @param {number} start
 * @param {number} len
 */
const createUint8ArrayView = (buf, start, len) => new Uint8Array(buf, start, len)

/**
 * Read variable length Uint8Array.
 *
 * Important: The Uint8Array still points to the underlying ArrayBuffer. Make sure to discard the result as soon as possible to prevent any memory leaks.
 *            Use `buffer.copyUint8Array` to copy the result into a new Uint8Array.
 *
 * @function
 * @param {AbstractDecoder} decoder
 * @return {Uint8Array<ArrayBuffer>}
 */
export const readVarUint8Array = decoder => readUint8Array(decoder, readVarUint(decoder))

/**
 * Read the rest of the content as an ArrayBuffer
 * @function
 * @param {Decoder} decoder
 * @return {Uint8Array<ArrayBuffer>}
 */
export const readTailAsUint8Array = decoder => readUint8Array(decoder, decoder.arr.length - decoder.pos)

/**
 * Read one byte as unsigned integer.
 * @function
 * @param {AbstractDecoder} decoder The decoder instance
 * @return {number} Unsigned 8-bit integer
 */
export const readUint8 = decoder => decoder.read()

/**
 * Read 2 bytes as unsigned integer.
 *
 * @function
 * @param {AbstractDecoder} decoder
 * @return {number} An unsigned integer.
 */
export const readUint16 = decoder =>
  decoder.read() + (decoder.read() << 8)

/**
 * Read 4 bytes as unsigned integer.
 *
 * @function
 * @param {AbstractDecoder} decoder
 * @return {number} An unsigned integer.
 */
export const readUint32 = decoder =>
  (decoder.read() +
  (decoder.read() << 8) +
  (decoder.read() << 16) +
  (decoder.read() << 24)) >>> 0

/**
 * Read 4 bytes as unsigned integer in big endian order.
 * (most significant byte first)
 *
 * @function
 * @param {AbstractDecoder} decoder
 * @return {number} An unsigned integer.
 */
export const readUint32BigEndian = decoder =>
  ((decoder.read() << 24) +
  (decoder.read() << 16) +
  (decoder.read() << 8) +
  decoder.read()) >>> 0

/**
 * Read unsigned integer (up to 53 bits) with variable length.
 * 1/8th of the storage is used as encoding overhead.
 *  * numbers < 2^7 is stored in one bytlength
 *  * numbers < 2^14 is stored in two bylength
 *
 * Throws if the integer is larger than `Number.MAX_SAFE_INTEGER` (2^53 - 1): the 8th byte may only hold the
 * remaining 4 bits and must not set the continue flag.
 *
 * @function
 * @param {AbstractDecoder} decoder
 * @return {number} An unsigned integer.length
 */
export const readVarUint = decoder => {
  let num = 0
  let mult = 1
  // bytes 1-7 hold 7 bits each
  while (mult < 2 ** 49) {
    const r = decoder.read()
    // num = num | ((r & binary.BITS7) << len)
    num = num + (r & binary.BITS7) * mult // shift $r << (7*#iterations) and add it to num
    if (r < binary.BIT8) {
      return num
    }
    mult *= 128 // next iteration, shift 7 "more" to the left
  }
  const last = decoder.read()
  if (last > binary.BITS4) {
    throw errorIntegerOutOfRange
  }
  return num + last * mult
}

/**
 * Read signed integer (up to 53 bits) with variable length.
 * 1/8th of the storage is used as encoding overhead.
 *  * numbers < 2^7 is stored in one bytlength
 *  * numbers < 2^14 is stored in two bylength
 * @todo This should probably create the inverse ~num if number is negative - but this would be a breaking change.
 *
 * Throws if the absolute value is larger than `Number.MAX_SAFE_INTEGER` (2^53 - 1): the 8th byte may only hold the
 * remaining 5 bits and must not set the continue flag.
 *
 * @function
 * @param {AbstractDecoder} decoder
 * @return {number} An unsigned integer.length
 */
export const readVarInt = decoder => {
  let r = decoder.read()
  let num = r & binary.BITS6
  let mult = 64
  const sign = (r & binary.BIT7) > 0 ? -1 : 1
  if ((r & binary.BIT8) === 0) {
    // don't continue reading
    return sign * num
  }
  // byte 1 holds 6 bits, bytes 2-7 hold 7 bits each
  while (mult < 2 ** 48) {
    r = decoder.read()
    // num = num | ((r & binary.BITS7) << len)
    num = num + (r & binary.BITS7) * mult
    if (r < binary.BIT8) {
      return sign * num
    }
    mult *= 128
  }
  r = decoder.read()
  if (r > binary.BITS5) {
    throw errorIntegerOutOfRange
  }
  return sign * (num + r * mult)
}

/**
 * We don't test this function anymore as we use native decoding/encoding by default now.
 * Better not modify this anymore..
 *
 * Transforming utf8 to a string is pretty expensive. The code performs 10x better
 * when String.fromCodePoint is fed with all characters as arguments.
 * But most environments have a maximum number of arguments per functions.
 * For effiency reasons we apply a maximum of 10000 characters at once.
 *
 * @function
 * @param {AbstractDecoder} decoder
 * @return {String} The read String.
 */
/* c8 ignore start */
export const _readVarStringPolyfill = decoder => {
  let remainingLen = readVarUint(decoder)
  if (remainingLen === 0) {
    return ''
  } else {
    let encodedString = String.fromCodePoint(readUint8(decoder)) // remember to decrease remainingLen
    if (--remainingLen < 100) { // do not create a Uint8Array for small strings
      while (remainingLen--) {
        encodedString += String.fromCodePoint(readUint8(decoder))
      }
    } else {
      while (remainingLen > 0) {
        const nextLen = remainingLen < 10000 ? remainingLen : 10000
        // this is dangerous, we create a fresh array view from the existing buffer
        const bytes = readUint8Array(decoder, nextLen)
        // Starting with ES5.1 we can supply a generic array-like object as arguments
        encodedString += String.fromCodePoint.apply(null, /** @type {any} */ (bytes))
        remainingLen -= nextLen
      }
    }
    return decodeURIComponent(escape(encodedString))
  }
}
/* c8 ignore stop */

/**
 * @function
 * @param {AbstractDecoder} decoder
 * @return {String} The read String
 */
export const _readVarStringNative = decoder =>
  /** @type any */ (string.utf8TextDecoder).decode(readVarUint8Array(decoder))

/**
 * Read string of variable length
 * * varUint is used to store the length of the string
 *
 * @function
 * @param {Decoder} decoder
 * @return {String} The read String
 *
 */
/* c8 ignore next */
export const readVarString = /* @__PURE__ */(() => string.utf8TextDecoder ? _readVarStringNative : _readVarStringPolyfill)()

/**
 * @param {AbstractDecoder} decoder
 * @return {Uint8Array}
 */
export const readTerminatedUint8Array = decoder => {
  const encoder = encoding.createEncoder()
  let b
  while (true) {
    b = readUint8(decoder)
    if (b === 0) {
      return encoder.toUint8Array()
    }
    if (b === 1) {
      b = readUint8(decoder)
    }
    encoder.write(b)
  }
}

/**
 * @param {AbstractDecoder} decoder
 * @return {string}
 */
export const readTerminatedString = decoder => string.decodeUtf8(readTerminatedUint8Array(decoder))

/**
 * Read the next `len` bytes as a DataView and hand it to `reader`. Mirror of
 * `encoding.writeOnDataView`.
 *
 * Important: The DataView is only valid for the duration of the `reader` call
 * and aliases the underlying buffer. Do not retain it.
 *
 * @template T
 * @param {AbstractDecoder} decoder
 * @param {number} len
 * @param {(dview:DataView<ArrayBuffer>,len:number)=>T} reader
 * @return {T}
 */
export const readFromDataView = (decoder, len, reader) =>
  decoder.readFrom(len, (buf, start, len) =>
    reader(new DataView(buf, start, len), len)
  )

/**
 * @param {AbstractDecoder} decoder
 */
export const readFloat32 = decoder => decoder.readFrom(4, _getFloat32)

/**
 * @param {ArrayBuffer} buf
 * @param {number} start
 */
const _getFloat32 = (buf, start) => new DataView(buf, start, 4).getFloat32(0, false)

/**
 * @param {AbstractDecoder} decoder
 */
export const readFloat64 = decoder => decoder.readFrom(8, _getFloat64)

/**
 * @param {ArrayBuffer} buf
 * @param {number} start
 */
const _getFloat64 = (buf, start) => new DataView(buf, start, 8).getFloat64(0, false)

/**
 * @param {AbstractDecoder} decoder
 */
export const readBigInt64 = decoder => decoder.readFrom(8, _getBigInt64)

/**
 * @param {ArrayBuffer} buf
 * @param {number} start
 */
const _getBigInt64 = (buf, start) => new DataView(buf, start, 8).getBigInt64(0, false)

/**
 * @param {AbstractDecoder} decoder
 */
export const readBigUint64 = decoder => decoder.readFrom(8, _getBigUint64)

/**
 * @param {ArrayBuffer} buf
 * @param {number} start
 */
const _getBigUint64 = (buf, start) => new DataView(buf, start, 8).getBigUint64(0, false)

/**
 * Read "any-encoded" content.
 *
 * Note: this implementation is non-recursive and optimized for performance. Bytecode size should
 * not exceed 500, so readAny stays inlineable, which will make it work well with different
 * decoders.
 *
 * Throws on data that is nested deeper than 10000 levels (`encoding.writeAny` doesn't write deeper data).
 *
 * @param {AbstractDecoder} decoder
 * @return {any}
 */
export const readAny = decoder => {
  let root = null
  /**
   * Innermost container that still expects children. Frames link to their parent frame.
   *
   * @type {ReadAnyFrame|null}
   */
  let head = null
  do {
    let v
    let isObj = false
    let len = 0
    const nextKey = head !== null && head.isObj ? readVarString(decoder) : null
    switch (decoder.read()) {
      // CASE 127: undefined
      case 127:
        v = undefined
        break
      // CASE 126: null
      case 126:
        v = null
        break
      // CASE 125: integer
      case 125:
        v = readVarInt(decoder)
        break
      // CASE 124: float32
      case 124:
        v = readFloat32(decoder)
        break
      // CASE 123: float64
      case 123:
        v = readFloat64(decoder)
        break
      // CASE 122: bigint
      case 122:
        v = readBigInt64(decoder)
        break
      // CASE 121: boolean (false)
      case 121:
        v = false
        break
      // CASE 120: boolean (true)
      case 120:
        v = true
        break
      // CASE 119: string
      case 119:
        v = readVarString(decoder)
        break
      // CASE 118: object<string,any>
      case 118: {
        len = readVarUint(decoder)
        isObj = true
        v = /** @type {Object<string,any>} */ ({})
        break
      }
      // CASE 117: array<any>
      case 117: {
        len = readVarUint(decoder)
        v = /** @type {Array<any>} */ ([])
        break
      }
      // CASE 116: Uint8Array
      case 116:
        v = readVarUint8Array(decoder)
        break
      /* c8 ignore next */
      default: error.unexpectedCase()
    }
    if (root === null) {
      root = v
    }
    // nesting level of the container that v belongs to (read before head may be completed below)
    /** @type {number} */
    const parentDepth = head === null ? 0 : head.depth
    if (head !== null) {
      if (nextKey === null) {
        head.v.push(v)
      } else if (nextKey !== '__proto__') {
        // assigning `__proto__` would replace the prototype of the decoded object, so the entry is ignored
        head.v[nextKey] = v
      }
      if (--head.len === 0) {
        // head is complete
        head = head.parent
      }
    }
    // descend into the object or array that was just read
    if (len > 0) {
      // reason: len > 0 only for objects and arrays, which the switch can't narrow `v` to outside of its cases
      const container = /** @type {Object<string,any>} */ (v)
      if (parentDepth === maxAnyDepth) {
        throw errorNestedTooDeep
      }
      head = { v: container, len, isObj, depth: parentDepth + 1, parent: head }
    }
  } while (head !== null)
  return root
}

/**
 * `v` is the object or array being filled. Its values are arbitrary decoded data. `depth` is its nesting level (the
 * root is at level 1). A completed frame is removed right away, so the `parent` chain is shorter than `depth`.
 *
 * @typedef {{ v: Object<string,any>, len: number, isObj: boolean, depth: number, parent: ReadAnyFrame|null }} ReadAnyFrame
 */

/**
 * T must not be null.
 *
 * @template T
 */
export class RleDecoder {
  /**
   * @param {Uint8Array<ArrayBuffer>} uint8Array
   * @param {(decoder: Decoder) => T} reader
   */
  constructor (uint8Array, reader) {
    this.decoder = createDecoder(uint8Array)
    /**
     * The reader
     */
    this.reader = reader
    /**
     * Current state
     * @type {T|null}
     */
    this.s = null
    this.count = 0
  }

  readValue () {
    if (this.count === 0) {
      this.s = this.reader(this.decoder)
      if (this.decoder.isEmpty) {
        // data written before the encoder wrote the count of the last run: repeat the last value forever
        this.count = -1
      } else {
        this.count = readVarUint(this.decoder) + 1 // see encoder implementation for the reason why this is incremented
      }
    }
    this.count--
    return /** @type {T} */ (this.s)
  }
}

/**
 * @function
 * @template T
 * @param {Uint8Array<ArrayBuffer>} uint8Array
 * @param {(decoder: Decoder) => T} reader
 * @return {RleDecoder<T>}
 */
/* @__NO_SIDE_EFFECTS__ */
export const createRleDecoder = (uint8Array, reader) => new RleDecoder(uint8Array, reader)

export class IntDiffDecoder {
  /**
   * @param {Uint8Array<ArrayBuffer>} uint8Array
   * @param {number} start
   */
  constructor (uint8Array, start) {
    this.decoder = createDecoder(uint8Array)
    /**
     * Current state
     * @type {number}
     */
    this.s = start
  }

  /**
   * @return {number}
   */
  readInt () {
    this.s += readVarInt(this.decoder)
    return this.s
  }
}

/**
 * @function
 * @param {Uint8Array<ArrayBuffer>} uint8Array
 * @param {number} start
 * @return {IntDiffDecoder}
 */
/* @__NO_SIDE_EFFECTS__ */
export const createIntDiffDecoder = (uint8Array, start) => new IntDiffDecoder(uint8Array, start)

export class RleIntDiffDecoder {
  /**
   * @param {Uint8Array<ArrayBuffer>} uint8Array
   * @param {number} start
   */
  constructor (uint8Array, start) {
    this.decoder = createDecoder(uint8Array)
    /**
     * Current state
     * @type {number}
     */
    this.s = start
    this.count = 0
  }

  /**
   * @return {number}
   */
  readInt () {
    if (this.count === 0) {
      this.s += readVarInt(this.decoder)
      if (this.decoder.isEmpty) {
        // data written before the encoder wrote the count of the last run: repeat the last value forever
        this.count = -1
      } else {
        this.count = readVarUint(this.decoder) + 1 // see encoder implementation for the reason why this is incremented
      }
    }
    this.count--
    return /** @type {number} */ (this.s)
  }
}

/**
 * @function
 * @param {Uint8Array<ArrayBuffer>} uint8Array
 * @param {number} start
 * @return {RleIntDiffDecoder}
 */
/* @__NO_SIDE_EFFECTS__ */
export const createRleIntDiffDecoder = (uint8Array, start) => new RleIntDiffDecoder(uint8Array, start)

export class UintOptRleDecoder {
  /**
   * @param {Uint8Array<ArrayBuffer>} uint8Array
   */
  constructor (uint8Array) {
    this.decoder = createDecoder(uint8Array)
    /**
     * @type {number}
     */
    this.s = 0
    this.count = 0
  }

  readUint () {
    if (this.count === 0) {
      this.s = readVarInt(this.decoder)
      // if the sign is negative, we read the count too, otherwise count is 1
      const isNegative = math.isNegativeZero(this.s)
      this.count = 1
      if (isNegative) {
        this.s = -this.s
        this.count = readVarUint(this.decoder) + 2
      }
    }
    this.count--
    return /** @type {number} */ (this.s)
  }
}

/**
 * @function
 * @param {Uint8Array<ArrayBuffer>} uint8Array
 * @return {UintOptRleDecoder}
 */
/* @__NO_SIDE_EFFECTS__ */
export const createUintOptRleDecoder = uint8Array => new UintOptRleDecoder(uint8Array)

export class IncUintOptRleDecoder {
  /**
   * @param {Uint8Array<ArrayBuffer>} uint8Array
   */
  constructor (uint8Array) {
    this.decoder = createDecoder(uint8Array)
    /**
     * @type {number}
     */
    this.s = 0
    this.count = 0
  }

  readUint () {
    if (this.count === 0) {
      this.s = readVarInt(this.decoder)
      // if the sign is negative, we read the count too, otherwise count is 1
      const isNegative = math.isNegativeZero(this.s)
      this.count = 1
      if (isNegative) {
        this.s = -this.s
        this.count = readVarUint(this.decoder) + 2
      }
    }
    this.count--
    return /** @type {number} */ (this.s++)
  }
}

/**
 * @function
 * @param {Uint8Array<ArrayBuffer>} uint8Array
 * @return {IncUintOptRleDecoder}
 */
/* @__NO_SIDE_EFFECTS__ */
export const createIncUintOptRleDecoder = uint8Array => new IncUintOptRleDecoder(uint8Array)

export class IntDiffOptRleDecoder {
  /**
   * @param {Uint8Array<ArrayBuffer>} uint8Array
   */
  constructor (uint8Array) {
    this.decoder = createDecoder(uint8Array)
    /**
     * @type {number}
     */
    this.s = 0
    this.count = 0
    this.diff = 0
  }

  /**
   * @return {number}
   */
  readInt () {
    if (this.count === 0) {
      const diff = readVarInt(this.decoder)
      // if the first bit is set, we read more data
      const hasCount = diff & 1
      this.diff = math.floor(diff / 2) // shift >> 1
      this.count = 1
      if (hasCount) {
        this.count = readVarUint(this.decoder) + 2
      }
    }
    this.s += this.diff
    this.count--
    return this.s
  }
}

/**
 * @function
 * @param {Uint8Array<ArrayBuffer>} uint8Array
 * @return {IntDiffOptRleDecoder}
 */
/* @__NO_SIDE_EFFECTS__ */
export const createIntDiffOptRleDecoder = uint8Array => new IntDiffOptRleDecoder(uint8Array)

export class StringDecoder {
  /**
   * @param {Uint8Array<ArrayBuffer>} uint8Array
   */
  constructor (uint8Array) {
    this.decoder = new UintOptRleDecoder(uint8Array)
    // the concatenated strings come first, followed by the rle-encoded string lengths
    this.str = readVarString(this.decoder.decoder)
    /**
     * @type {number}
     */
    this.spos = 0
  }

  /**
   * @return {string}
   */
  readString () {
    const end = this.spos + this.decoder.readUint()
    if (end > this.str.length) {
      throw errorUnexpectedEndOfArray
    }
    const res = this.str.slice(this.spos, end)
    this.spos = end
    return res
  }
}

/**
 * @function
 * @param {Uint8Array<ArrayBuffer>} uint8Array
 * @return {StringDecoder}
 */
/* @__NO_SIDE_EFFECTS__ */
export const createStringDecoder = uint8Array => new StringDecoder(uint8Array)
