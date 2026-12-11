// @ts-ignore
import webcrypto from 'isomorphic-webcrypto/src/react-native'

webcrypto.ensureSecure()

export const subtle = webcrypto.subtle

/**
 * The polyfill writes one random byte into each element of the array, so an element of a
 * Uint16Array or Uint32Array never exceeds 255. It fills bytes correctly, so it is handed the
 * bytes of the view.
 *
 * @template {ArrayBufferView} T
 * @param {T} array
 * @return {T}
 */
export const getRandomValues = array => {
  webcrypto.getRandomValues(new Uint8Array(array.buffer, array.byteOffset, array.byteLength))
  return array
}
