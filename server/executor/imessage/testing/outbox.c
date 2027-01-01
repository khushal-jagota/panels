// Run twice in a disposable home so no in-memory state survives the handoff.
#include "../outbox.h"
#include <assert.h>

#define BUNDLE "example.helper"
#define FIRST "12345678-1234-1234-1234-1234567890AB"
#define SECOND "12345678-1234-1234-1234-1234567890AC"
#define THIRD "12345678-1234-1234-1234-1234567890AD"
#define FOURTH "12345678-1234-1234-1234-1234567890AE"
#define FIFTH "12345678-1234-1234-1234-1234567890AF"
#define RECORD(id) "Library/Application Support/" BUNDLE "/" id
#define ROOT "Library/Messages/Attachments/" BUNDLE "/"
#define FILE_NAME "photo 1.png"
#define FILE_PATH(id) ROOT id "/" FILE_NAME

int main(int argc, char **argv) {
    assert(argc == 3 && !chdir(argv[1]));
    char home[PATH_MAX];
    assert(getcwd(home,sizeof(home)));
    if (!strcmp(argv[2],"prepare")) {
        assert(!mkdir("Library",0700) && !mkdir("Library/Application Support",0700));
        assert(!mkdir("Library/Messages",0700));
        assert(!symlink("..","Library/Messages/Attachments"));
        assert(!stageFile(home,BUNDLE,FIRST,FILE_NAME,"x",1));
        assert(!unlink("Library/Messages/Attachments"));
        assert(!stageFile(home,BUNDLE,FIRST,"../other","x",1));
        const char *ids[] = {FIRST,SECOND,THIRD,FOURTH};
        for (size_t i=0; i<4; ++i) assert(stageFile(home,BUNDLE,ids[i],FILE_NAME,"x",1));
        assert(stageFile(home,BUNDLE,FIFTH,FILE_NAME,"x",1));
        assert(!rename(ROOT FIFTH,"moved"));
        assert(!rename(FILE_PATH(THIRD),"original"));
        assert(!symlink(home,FILE_PATH(THIRD)));
        assert(!rename(FILE_PATH(FOURTH),"other"));
        assert(!rename("original",FILE_PATH(FOURTH)));
        assert(!mkdir(ROOT SECOND "/unrelated",0700));
        return 0;
    }
    // A missing folder ends cleanup immediately, even without database access.
    cleanOutbox(home,BUNDLE,NULL,time(NULL));
    assert(access(RECORD(FIFTH),F_OK) && errno == ENOENT);
    assert(!access("moved/" FILE_NAME,F_OK));
    sqlite3 *db;
    assert(sqlite3_open("chat.db",&db) == SQLITE_OK);
    time_t later = time(NULL) + 86401;
    cleanOutbox(home,BUNDLE,db,later);
    assert(!access(FILE_PATH(SECOND),F_OK));
    assert(sqlite3_exec(db,"CREATE TABLE attachment(filename TEXT);"
        "INSERT INTO attachment VALUES('~/" ROOT SECOND "/other.png');"
        "INSERT INTO attachment VALUES('~/" FILE_PATH(FIRST) "');",NULL,NULL,NULL) == SQLITE_OK);
    sqlite3_close(db);
    assert(sqlite3_open_v2("chat.db",&db,SQLITE_OPEN_READONLY,NULL) == SQLITE_OK);
    cleanOutbox(home,BUNDLE,db,time(NULL));
    assert(!access(FILE_PATH(SECOND),F_OK));
    cleanOutbox(home,BUNDLE,db,later);
    assert(!access(FILE_PATH(FIRST),F_OK));
    assert(access(FILE_PATH(SECOND),F_OK) && errno == ENOENT);
    assert(!access(ROOT SECOND "/unrelated",F_OK));
    struct stat s;
    assert(!lstat(FILE_PATH(THIRD),&s) && S_ISLNK(s.st_mode));
    assert(!access(FILE_PATH(FOURTH),F_OK));
    sqlite3_close(db);

    // Loss of access is different from a missing folder.
    assert(!chmod("Library/Messages",0000));
    assert(!stat(RECORD(FOURTH),&s));
    time_t limit = s.st_mtime + 7 * 86400;
    cleanOutbox(home,BUNDLE,NULL,limit-1);
    assert(!access(RECORD(FOURTH),F_OK));
    cleanOutbox(home,BUNDLE,NULL,limit);
    assert(access(RECORD(FOURTH),F_OK) && errno == ENOENT);
    assert(!chmod("Library/Messages",0700));
    assert(!access(FILE_PATH(FOURTH),F_OK));

    assert(stageFile(home,BUNDLE,FIFTH,FILE_NAME,"x",1));
    assert(!rename("Library/Messages/Attachments","moved-root"));
    cleanOutbox(home,BUNDLE,NULL,time(NULL));
    assert(access(RECORD(FIFTH),F_OK) && errno == ENOENT);
    assert(!access("moved-root/" BUNDLE "/" FIFTH "/" FILE_NAME,F_OK));

    // The folder of an earlier identifier goes, but not while it holds a receipt.
    assert(!rename("moved-root","Library/Messages/Attachments"));
    assert(stageFile(home,BUNDLE,"12345678-1234-1234-1234-1234567890B0",FILE_NAME,"x",1));
    int index = open(RECORD("index.json"),O_WRONLY | O_CREAT,0600);
    assert(index >= 0 && !close(index));
    forgetOutbox(home,BUNDLE,"index.json");
    assert(!access(RECORD("index.json"),F_OK));
    assert(!unlink(RECORD("12345678-1234-1234-1234-1234567890B0")));
    forgetOutbox(home,BUNDLE,"index.json");
    assert(access("Library/Application Support/" BUNDLE,F_OK) && errno == ENOENT);
    return 0;
}
