package org.javacam.reading;

import java.util.List;
import java.util.Map;
import org.apache.ibatis.annotations.*;

@Mapper
public interface ReferenceMapper {
    @Select("SELECT document_version FROM reference_import WHERE source_key=#{key}")
    String version(String key);

    @Select("SELECT signature FROM reference_import WHERE source_key=#{key}")
    String signature(String key);

    @Insert("INSERT INTO reference_import(source_key) VALUES (#{key}) ON DUPLICATE KEY UPDATE source_key=VALUES(source_key)")
    void acquire(String key);

    @Select("SELECT signature FROM reference_import WHERE source_key=#{key} FOR UPDATE")
    String locked(String key);

    @Update("""
        UPDATE reference_import SET paper_id=#{paper}, title=#{title}, document_version=#{version},
        signature=#{signature}, provenance=#{provenance}, status=#{status}, reported_count=#{reported},
        source_count=#{count} WHERE source_key=#{key}
        """)
    void completed(String key, String paper, String title, String version, String signature,
                   String provenance, String status, Integer reported, int count);

    @Delete("DELETE FROM reference_edge WHERE source_key=#{key}")
    void clear(String key);

    @Insert("""
        <script>INSERT INTO reference_edge(source_key,ordinal_no,target_id,group_id,group_label,title,entry,url,catalog_id,evidence)
        VALUES <foreach collection='rows' item='r' separator=','>
        (#{key},#{r.ordinal},#{r.target},#{r.groupId},#{r.label},#{r.title},#{r.entry},#{r.url},#{r.catalogId},#{r.evidence})
        </foreach></script>
        """)
    void insert(String key, List<Bibliography.Row> rows);

    @Select("SELECT id FROM catalog_paper WHERE active=1")
    List<String> catalogIds();

    @Select("SELECT title FROM catalog_paper WHERE active=1 AND id=#{id}")
    String catalogTitle(String id);

    @Select("""
        SELECT title, paper_id AS paperId, document_version AS documentVersion, provenance,
        status, reported_count AS reportedCount, source_count AS sourceCount FROM reference_import WHERE source_key=#{key}
        """)
    Map<String,Object> metadata(String key);

    @Select("""
        SELECT group_id AS id, group_label AS label, COUNT(*) AS count FROM reference_edge WHERE source_key=#{key}
        GROUP BY group_id,group_label ORDER BY MIN(ordinal_no)
        """)
    List<Map<String,Object>> groups(String key);

    String INCOMING = """
        FROM reference_edge e JOIN reference_import i ON i.source_key=e.source_key
        JOIN catalog_paper p ON p.id=i.paper_id AND p.active=1 WHERE e.catalog_id=#{id}
        """;

    @Select("SELECT COUNT(DISTINCT p.id) " + INCOMING)
    int citingCount(String id);

    @Select("SELECT DISTINCT p.id,p.title,p.year " + INCOMING + " AND p.id > #{after} ORDER BY p.id LIMIT 13")
    List<Map<String,Object>> citing(String id, String after);

    String FILTER = """
        FROM reference_edge WHERE source_key=#{key}
        <if test="group != null">AND group_id=#{group}</if>
        <if test="query != ''">AND (LOCATE(#{query},entry)>0 OR LOCATE(#{query},title)>0 OR LOCATE(#{query},target_id)>0)</if>
        """;

    @Select("<script>SELECT COUNT(*) " + FILTER + "</script>")
    int count(String key, String group, String query);

    @Select("""
        <script>SELECT ordinal_no AS ordinal, target_id AS targetId, title, entry, url,
        group_id AS groupId, group_label AS groupLabel,
        (SELECT p.id FROM catalog_paper p WHERE p.id=reference_edge.catalog_id AND p.active=TRUE) AS catalogId,
        evidence, direction
        """ + FILTER + " AND ordinal_no &gt; #{after} ORDER BY ordinal_no LIMIT #{limit}</script>")
    List<Map<String,Object>> page(String key, String group, String query, int after, int limit);
}
