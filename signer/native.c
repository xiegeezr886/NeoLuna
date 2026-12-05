// SPDX-License-Identifier: AGPL-3.0-only
// Based on nimeng1299/SignServer, Copyright (C) 2025 Moew72.
// Load an unchanged, hash-checked module copy in THIS process. Never attach to QQ.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <link.h>
#include <stdint.h>
#include <string.h>

typedef long long (*sign_fn)(const char *, const unsigned char *, int, int, unsigned char *);
static sign_fn signing;
static uintptr_t base;
static uintptr_t signing_offset;
static char load_error[512];
const char *neoluna_error(void) { return load_error; }
static int loader_failure(int code) {
    const char *error = dlerror();
    if (error) { strncpy(load_error, error, sizeof(load_error) - 1); load_error[sizeof(load_error) - 1] = 0; }
    return code;
}
void qq_magic_napi_register(void *unused) { (void)unused; }

static int locate(struct dl_phdr_info *info, size_t size, void *unused) {
    (void)size; (void)unused;
    if (info->dlpi_addr != base) return 0;
    for (int i = 0; i < info->dlpi_phnum; ++i) {
        const ElfW(Phdr) *p = &info->dlpi_phdr[i];
        if (p->p_type == PT_LOAD && (p->p_flags & PF_X) &&
            signing_offset >= p->p_vaddr && signing_offset < p->p_vaddr + p->p_memsz) {
            signing = (sign_fn)(base + signing_offset);
            return 1;
        }
    }
    return 0;
}
// The entry offset differs per client build. It is supplied by the verified
// module manifest, never guessed and never derived from the file at runtime.
int neoluna_init(const char *module_path, unsigned long long offset) {
    if (signing) return -1;
    if (!module_path || offset == 0) return -1;
    if (!dlopen("libgnutls.so.30", RTLD_LAZY | RTLD_GLOBAL)) return loader_failure(-2);
    void *module = dlopen(module_path, RTLD_LAZY);
    if (!module) return loader_failure(-3);
    struct link_map *map = NULL;
    if (dlinfo(module, RTLD_DI_LINKMAP, &map) || !map) return -4;
    base = (uintptr_t)map->l_addr;
    signing_offset = (uintptr_t)offset;
    dl_iterate_phdr(locate, NULL);
    return signing ? 0 : -5;
}
int neoluna_sign(const char *command, const unsigned char *body, int length, int seq, unsigned char *out) {
    if (!signing || !command || !body || !out || length < 0 || length > 1048576) return -1;
    memset(out, 0, 0x300);
    signing(command, body, length, seq, out);
    return out[0x2ff] ? 0 : -2;
}
