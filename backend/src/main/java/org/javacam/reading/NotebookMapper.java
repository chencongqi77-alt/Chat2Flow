package org.javacam.reading;

import java.util.List;
import java.util.Map;
import org.apache.ibatis.annotations.*;

@Mapper
interface NotebookMapper {
    @Select("""
        SELECT revision,body FROM reading_notebook
        WHERE username=#{user} AND job_id=#{job} AND document_version=#{version}
        """)
    Map<String,Object> find(String user,String job,String version);

    @Select("""
        SELECT job_id AS job, title, outgoing, document_version AS version,
               CAST(UNIX_TIMESTAMP(updated_at)*1000 AS UNSIGNED) AS updated FROM reading_notebook
        WHERE username=#{user} ORDER BY updated_at DESC
        """)
    List<Map<String,Object>> index(String user);

    @Insert("""
        INSERT IGNORE INTO reading_notebook
        (username,job_id,document_version,title,body,outgoing,revision)
        VALUES (#{user},#{job},#{version},#{title},#{body},#{links},1)
        """)
    int create(String user,String job,String version,String title,String body,String links);

    @Update("""
        UPDATE reading_notebook SET title=#{title},body=#{body},outgoing=#{links},revision=revision+1
        WHERE username=#{user} AND job_id=#{job} AND document_version=#{version} AND revision=#{revision}
        """)
    int update(String user,String job,String version,String title,String body,String links,long revision);
}
