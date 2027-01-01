/* Kantasu BPS patcher - applies romhacking.com (flips 'floating' varint)
 * .bps patches to the site's own Super Mario 64 (US) base ROM, in the
 * browser, so the site never ships prebuilt hacked ROMs. Byte-for-byte
 * port of the verified Python reference (romwork/bps_flips.py); every
 * patch on the site is verified against romhacking.com's published SHA1
 * with this exact file (Node harness) before deployment.
 * UMD: window.KantasuBPS in the browser, module.exports under Node. */
(function (root, factory) {
    var api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.KantasuBPS = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    // ---- CRC32 (IEEE 0xEDB88320, table-driven) ----
    var CRC_TABLE = (function () {
        var t = new Uint32Array(256);
        for (var n = 0; n < 256; n++) {
            var c = n;
            for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
            t[n] = c >>> 0;
        }
        return t;
    })();
    function crc32(buf, start, end) {
        start = start || 0; end = (end == null) ? buf.length : end;
        var c = 0xFFFFFFFF;
        for (var i = start; i < end; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
        return (c ^ 0xFFFFFFFF) >>> 0;
    }

    // ---- flips 'floating' varint decoder ----
    function ReadNumStream(buf, pos) {
        this.buf = buf; this.pos = pos || 0;
    }
    ReadNumStream.prototype.read = function () {
        var buf = this.buf, out = 0, shift = 0, b, add;
        for (;;) {
            b = buf[this.pos]; this.pos++;
            add = b & 0x7F;
            if (shift) add += 1;
            out += add * Math.pow(2, shift);   // add << shift, but stays exact past 32 bits
            if (b & 0x80) return out;
            shift += 7;
        }
    };

    function applyBps(source, patch) {
        if (!(source instanceof Uint8Array)) throw new Error('source must be Uint8Array');
        if (!(patch instanceof Uint8Array)) throw new Error('patch must be Uint8Array');
        if (patch.length < 16) throw new Error('patch too small');
        if (patch[0] !== 0x42 || patch[1] !== 0x50 || patch[2] !== 0x53 || patch[3] !== 0x31)
            throw new Error('not a BPS1 patch');

        var patchEnd = patch.length - 12;
        var crcInE = (patch[patchEnd] | (patch[patchEnd + 1] << 8) | (patch[patchEnd + 2] << 16) | (patch[patchEnd + 3] << 24)) >>> 0;
        var crcOutE = (patch[patchEnd + 4] | (patch[patchEnd + 5] << 8) | (patch[patchEnd + 6] << 16) | (patch[patchEnd + 7] << 24)) >>> 0;
        var crcPatchE = (patch[patchEnd + 8] | (patch[patchEnd + 9] << 8) | (patch[patchEnd + 10] << 16) | (patch[patchEnd + 11] << 24)) >>> 0;
        if (crc32(patch, 0, patch.length - 4) !== crcPatchE) throw new Error('patch CRC mismatch');

        var s = new ReadNumStream(patch, 4);
        var inLen = s.read(), outLen = s.read();
        if (inLen !== source.length) throw new Error('source length mismatch (patch wants ' + inLen + ', got ' + source.length + ')');
        if (crc32(source) !== crcInE) throw new Error('source CRC mismatch - wrong base ROM');

        var metadataLen = s.read();
        s.pos += metadataLen;

        var target = new Uint8Array(outLen);
        var outAt = 0, inReadAt = 0, outReadAt = 0;

        while (s.pos < patchEnd) {
            var instr = s.read();
            var length = ((instr / 4) | 0) + 1;   // instr >> 2
            var action = instr & 3;
            if (outAt + length > outLen) throw new Error('output overrun');

            if (action === 0) {                       // SourceRead
                if (outAt + length > source.length) throw new Error('source-read overrun');
                target.set(source.subarray(outAt, outAt + length), outAt);
                outAt += length;
            } else if (action === 1) {               // TargetRead
                target.set(patch.subarray(s.pos, s.pos + length), outAt);
                s.pos += length; outAt += length;
            } else if (action === 2) {               // SourceCopy
                var enc = s.read();
                var dist = (enc / 2) | 0;            // enc >> 1
                if (enc & 1) inReadAt -= dist; else inReadAt += dist;
                if (inReadAt < 0 || inReadAt + length > source.length) throw new Error('source-copy bounds');
                target.set(source.subarray(inReadAt, inReadAt + length), outAt);
                outAt += length; inReadAt += length;
            } else {                                 // TargetCopy
                var encT = s.read();
                var distT = (encT / 2) | 0;
                if (encT & 1) outReadAt -= distT; else outReadAt += distT;
                if (outReadAt < 0 || outReadAt >= outAt || outReadAt + length > outLen) throw new Error('target-copy bounds');
                // self-referential: copy byte-by-byte (ranges may overlap)
                for (var i = 0; i < length; i++) target[outAt + i] = target[outReadAt + i];
                outAt += length; outReadAt += length;
            }
        }
        if (s.pos !== patchEnd) throw new Error('patch not fully consumed');
        if (outAt !== outLen) throw new Error('target not fully written');
        if (crc32(target) !== crcOutE) throw new Error('target CRC mismatch');
        return target;
    }

    return { apply: applyBps, crc32: crc32 };
});
