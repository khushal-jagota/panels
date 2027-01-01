// Messages can keep the original file as the attachment. Keep a separate receipt
// so cleanup never has to walk the Messages tree or guess which files we made.
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <sqlite3.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

typedef struct {
    uint64_t directory, device, inode;
#ifdef __APPLE__
    struct timespec created;
#endif
    char name[NAME_MAX + 1];
} Receipt;

static int childDirectory(int parent, const char *name, bool create) {
    if (create && mkdirat(parent,name,0700) && errno != EEXIST) return -1;
    return openat(parent,name,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
}

static int privateFolder(const char *home, const char *bundle, bool attachments, bool create) {
    const char *components[] = {"Library",attachments ? "Messages" : "Application Support",
                                attachments ? "Attachments" : bundle,attachments ? bundle : NULL,NULL};
    int fd = open(home,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    for (int i=0; fd >= 0 && components[i]; ++i) {
        int next = childDirectory(fd,components[i],create && i >= 2);
        int error = errno;
        close(fd);
        if (next < 0) { errno = error; return -1; }
        fd = next;
    }
    struct stat s;
    if (fd >= 0 && (fstat(fd,&s) || s.st_uid != geteuid() || (s.st_mode & 0077))) {
        close(fd);
        errno = EACCES;
        return -1;
    }
    return fd;
}

static bool component(const char *name) {
    return *name && strlen(name) <= NAME_MAX && !strchr(name,'/') && strcmp(name,".") && strcmp(name,"..");
}

static bool writeAll(int fd, const unsigned char *data, size_t count) {
    while (count) {
        ssize_t n = write(fd,data,count);
        if (n <= 0) return false;
        data += n;
        count -= n;
    }
    return true;
}

static bool stageFile(const char *home, const char *bundle, const char *id, const char *name,
                      const void *bytes, size_t length) {
    if (!name || !component(name) || !component(id)) return false;
    int records = privateFolder(home,bundle,false,true);
    if (records < 0) return false;
    int root = privateFolder(home,bundle,true,true);
    int directory = -1, file = -1, record = -1;
    bool ok = false;
    struct stat fileInfo, folderInfo;
    if (root < 0 || mkdirat(root,id,0700)) goto done;
    directory = childDirectory(root,id,false);
    if (directory < 0 || fstat(directory,&folderInfo)) goto done;
    int flags = O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC;
    file = openat(directory,name,flags,0600);
    if (file < 0 || fstat(file,&fileInfo)) goto done;
    Receipt receipt = {.directory=folderInfo.st_ino,.device=fileInfo.st_dev,.inode=fileInfo.st_ino};
#ifdef __APPLE__
    receipt.created = fileInfo.st_birthtimespec;
#endif
    strcpy(receipt.name,name);
    record = openat(records,id,flags,0600);
    if (record < 0 || !writeAll(record,(const unsigned char *)&receipt,sizeof(receipt)) || fsync(record)) goto done;
    ok = writeAll(file,bytes,length) && !fsync(file);
done:
    if (record >= 0) close(record);
    if (file >= 0) close(file);
    if (directory >= 0) close(directory);
    if (root >= 0) close(root);
    close(records);
    return ok;
}

// Messages stores both absolute and home-relative paths. Only one file goes
// in each UUID folder. If its name was escaped or normalized, err on keeping it.
static int attachmentStatus(sqlite3 *db, const char *bundle, const char *id, const char *name) {
    char part[PATH_MAX];
    snprintf(part,sizeof(part),"/Attachments/%s/%s/",bundle,id);
    sqlite3_stmt *query = NULL;
    int status = sqlite3_prepare_v2(db,
        "SELECT filename FROM attachment WHERE instr(lower(filename),lower(?))",-1,&query,NULL);
    if (status != SQLITE_OK) return status;
    status = sqlite3_bind_text(query,1,part,-1,SQLITE_STATIC);
    if (status == SQLITE_OK) {
        while ((status = sqlite3_step(query)) == SQLITE_ROW) {
            const char *path = (const char *)sqlite3_column_text(query,0);
            const char *leaf = path ? strrchr(path,'/') : NULL;
            if (!leaf || sqlite3_stricmp(leaf+1,name) == 0 || strchr(leaf,'%')) break;
            bool normalized = false;
            for (const unsigned char *p=(const unsigned char *)leaf; *p; ++p)
                if (*p >= 128) normalized = true;
            if (normalized) break;
        }
    }
    sqlite3_finalize(query);
    return status;
}

static void checkFile(int records, int root, bool missing, const char *bundle, const char *id,
                      sqlite3 *db, time_t now) {
    if (strlen(id) != 36 || strspn(id,"0123456789ABCDEF-") != 36) return;
    struct stat s;
    if (fstatat(records,id,&s,AT_SYMLINK_NOFOLLOW) || !S_ISREG(s.st_mode) ||
        s.st_nlink != 1 || s.st_uid != geteuid()) return;
    time_t age = now - s.st_mtime;
    // The receipt can expire even if the helper has lost access to Messages.
    if (missing || age >= 7 * 86400) {
        unlinkat(records,id,0);
        return;
    }
    if (root < 0) return;
    int directory = childDirectory(root,id,false);
    if (directory < 0) {
        if (errno == ENOENT) unlinkat(records,id,0);
        return;
    }
    if (!db || age < 86400) { close(directory); return; }
    int fd = openat(records,id,O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) { close(directory); return; }
    Receipt receipt;
    bool valid = s.st_size == sizeof(receipt) && read(fd,&receipt,sizeof(receipt)) == sizeof(receipt);
    close(fd);
    if (!valid || receipt.name[NAME_MAX] || !component(receipt.name)) { close(directory); return; }

    int status = attachmentStatus(db,bundle,id,receipt.name);
    if (status != SQLITE_ROW && status != SQLITE_DONE) { close(directory); return; }
    if (fstat(directory,&s) || s.st_ino != receipt.directory) { close(directory); return; }
    if (fstatat(directory,receipt.name,&s,AT_SYMLINK_NOFOLLOW)) {
        if (errno == ENOENT) unlinkat(records,id,0);
        close(directory);
        return;
    }
    bool same = S_ISREG(s.st_mode) &&
        s.st_uid == geteuid() && s.st_nlink == 1 && (uint64_t)s.st_dev == receipt.device && s.st_ino == receipt.inode;
#ifdef __APPLE__
    same = same && s.st_birthtimespec.tv_sec == receipt.created.tv_sec &&
        s.st_birthtimespec.tv_nsec == receipt.created.tv_nsec;
#endif
    if (same) {
        if (status == SQLITE_ROW) {
            // The chat now owns this file. Never try to collect it again.
            unlinkat(records,id,0);
        } else if (!unlinkat(directory,receipt.name,0)) {
            unlinkat(root,id,AT_REMOVEDIR);
            unlinkat(records,id,0);
        }
    }
    close(directory);
}

static void cleanOutbox(const char *home, const char *bundle, sqlite3 *db, time_t now) {
    int records = privateFolder(home,bundle,false,false);
    if (records < 0) return;
    DIR *list = fdopendir(records);
    if (!list) { close(records); return; }
    int root = privateFolder(home,bundle,true,false);
    bool missing = root < 0 && errno == ENOENT;
    struct dirent *entry;
    while ((entry = readdir(list))) checkFile(records,root,missing,bundle,entry->d_name,db,now);
    if (root >= 0) close(root);
    closedir(list);
}

/* Takes the folder of an earlier identifier away when it holds no receipt, only this one file or nothing. */
static void forgetOutbox(const char *home, const char *bundle, const char *file) {
    int records = privateFolder(home,bundle,false,false);
    if (records < 0) return;
    DIR *list = fdopendir(records);
    if (!list) { close(records); return; }
    bool other = false;
    struct dirent *entry;
    while ((entry = readdir(list)))
        if (strcmp(entry->d_name,".") && strcmp(entry->d_name,"..") && strcmp(entry->d_name,file)) other = true;
    if (!other) {
        unlinkat(records,file,0);
        int parent = openat(records,"..",O_RDONLY | O_DIRECTORY | O_CLOEXEC);
        if (parent >= 0) { unlinkat(parent,bundle,AT_REMOVEDIR); close(parent); }
    }
    closedir(list);
}
