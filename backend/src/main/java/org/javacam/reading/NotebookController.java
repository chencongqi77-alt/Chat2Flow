package org.javacam.reading;

import java.security.Principal;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import org.javacam.common.AccountApi;
import org.javacam.document.JobAccess;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@AccountApi
class NotebookController {
    private final NotebookMapper db;
    private final ReadingRecordService records;
    private final ObjectMapper json;

    NotebookController(NotebookMapper db,ReadingRecordService records,ObjectMapper json) {
        this.db=db;
        this.records=records;
        this.json=json;
    }

    record Save(String documentVersion, long revision, String title, List<String> links, JsonNode body) {}
    record Snapshot(String documentVersion,long revision,JsonNode body) {}

    @GetMapping("/api/reading-records/notebooks")
    List<Map<String,Object>> index(Principal principal) {
        return db.index(principal.getName());
    }

    @GetMapping("/api/reading-records/{job}/notebook")
    Snapshot read(Principal principal,@PathVariable String job,
                  @RequestAttribute(name=JobAccess.RETIRED_JOB, required=false) Boolean retired) throws IOException {
        if (Boolean.TRUE.equals(retired)) throw new ResponseStatusException(HttpStatus.GONE, JobAccess.RETIRED_MESSAGE);
        String version=records.edition(job).version();
        var row=db.find(principal.getName(),job,version);
        return row==null ? new Snapshot(version,0,null)
            : new Snapshot(version,((Number)row.get("revision")).longValue(),json.readTree((String)row.get("body")));
    }

    @PostMapping("/api/reading-records/{job}/notebook")
    Map<String,Long> save(Principal principal,@PathVariable String job,@RequestBody Save data) throws IOException {
        if(data.title()==null || data.title().isBlank() || data.title().length()>255 || data.revision()<0 ||
                data.links()==null || data.links().size()>1500 || data.links().stream().anyMatch(x->x==null||x.length()>255) ||
                data.body()==null || !"doc".equals(data.body().path("doc").path("type").asString("")) ||
                !data.body().path("doc").path("content").isArray())
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"笔记格式无效");
        String version=records.edition(job).version();
        if(!version.equals(data.documentVersion()))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"论文版本已更新，请先导出当前笔记");
        String user=principal.getName(),body=json.writeValueAsString(data.body()),links=json.writeValueAsString(data.links());
        if(body.length()>4_000_000)
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE,"笔记过长，请先导出备份");
        int changed=data.revision()==0 ? db.create(user,job,version,data.title(),body,links)
            : db.update(user,job,version,data.title(),body,links,data.revision());
        if(changed!=1) throw new ResponseStatusException(HttpStatus.CONFLICT,"其他窗口已修改笔记，请先导出当前版本再刷新");
        return Map.of("revision",data.revision()+1);
    }
}
