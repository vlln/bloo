export interface RelayFrameHeader {
  brainId?: string
  deviceId?: string
  kind?: string
  streamId?: string
  seq?: number
  clientMsgId?: string
}

export interface SealedRelayFrame extends RelayFrameHeader {
  v: 1
  iv: string
  ct: string
}

export interface PairingTokenPayload {
  v: 1
  relay: string
  lan: string
  brainId: string
  brainPub: string
  code: string
  key: string
}

export function bytesToBase64Url(input: Uint8Array | ArrayBuffer): string
export function base64UrlToBytes(raw: string): Uint8Array
export function randomBase64Url(byteLen?: number): string
export function sha256HexWeb(input: string | Uint8Array | ArrayBuffer): Promise<string>
export function generateX25519KeyPair(): Promise<{ publicKeyB64: string; privateKeyJwk: JsonWebKey }>
export function validateX25519PublicKey(pubB64: string): Promise<boolean>
export function computeKeyFingerprint(pubB64: string): Promise<string>
export function derivePairKeys(params: {
  myPrivJwk: JsonWebKey
  peerPubB64: string
  pairKeyB64: string
}): Promise<{ pairEncKey: CryptoKey; relayAuthToken: string }>
export function deriveSessionKey(params: {
  myPrivJwk: JsonWebKey
  peerPubB64: string
  brainId: string
  deviceId: string
}): Promise<CryptoKey>
export function buildFrameAad(header: RelayFrameHeader): Uint8Array
export function sealFrame(aesKey: CryptoKey, header: RelayFrameHeader, payloadObj: unknown): Promise<SealedRelayFrame>
export function openFrame<T = unknown>(aesKey: CryptoKey, frame: SealedRelayFrame): Promise<T>
export function encodePairingToken(info: Partial<PairingTokenPayload>): string
export function decodePairingToken(raw: string): PairingTokenPayload | null
