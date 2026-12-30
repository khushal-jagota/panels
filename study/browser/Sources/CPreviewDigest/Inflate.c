#include "Inflate.h"
#include "zlib.h"

int preview_inflate(uint8_t *dest, unsigned capacity, const uint8_t *input, unsigned length) {
    z_stream stream = {0};
    stream.next_in = (Bytef *)input;
    stream.avail_in = length;
    stream.next_out = dest;
    stream.avail_out = capacity;
    if (inflateInit2(&stream, -MAX_WBITS) != Z_OK) return -1;
    int status = inflate(&stream, Z_FINISH);
    int size = status == Z_STREAM_END && !stream.avail_in ? (int)stream.total_out : -1;
    inflateEnd(&stream);
    return size;
}
