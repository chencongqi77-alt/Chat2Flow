package org.javacam.catalog;

import java.util.List;
import org.apache.ibatis.annotations.*;

@Mapper
interface CitationMapper {
    record Work(String id, String title, String url, List<String> surveys) {}
    record Ranked(String id, String title, String url, int surveyCount) {}
    record Survey(String id, String title, int year, String pdf, String url) {}

    @Select("SELECT fingerprint FROM catalog_citation_snapshot WHERE id=1 FOR UPDATE")
    String lockSnapshot();
    @Update("UPDATE catalog_citation_snapshot SET fingerprint=#{hash} WHERE id=1")
    void finish(String hash);
    @Delete("DELETE FROM catalog_survey_citation LIMIT 5000")
    int clearEdges();
    @Delete("DELETE FROM catalog_cited_work LIMIT 5000")
    int clearWorks();

    @Insert("""
        <script>INSERT INTO catalog_cited_work(id,title) VALUES
        <foreach collection='works' item='w' separator=','>(#{w.id},#{w.title})</foreach></script>
        """)
    void saveWorks(@Param("works") List<Work> works);
    @Insert("""
        <script>INSERT INTO catalog_cited_work_source(work_id,url) VALUES
        <foreach collection='works' item='w' separator=','>(#{w.id},#{w.url})</foreach></script>
        """)
    void saveSources(@Param("works") List<Work> works);
    @Insert("""
        <script>INSERT INTO catalog_survey_citation(paper_id,work_id) VALUES
        <foreach collection='works' item='w' separator=','>
        <foreach collection='w.surveys' item='paper' separator=','>(#{paper},#{w.id})</foreach>
        </foreach></script>
        """)
    void saveEdges(@Param("works") List<Work> works);

    String SCOPE = """
        FROM catalog_survey_citation c JOIN catalog_paper p ON p.id=c.paper_id AND p.active=TRUE
        <if test='topic != null'>JOIN catalog_membership m ON m.paper_id=p.id AND m.topic_id=#{topic}</if>
        """;

    @Select("<script>SELECT w.id,w.title,s.url,r.surveyCount FROM (SELECT c.work_id,COUNT(*) AS surveyCount "
            + SCOPE + " GROUP BY c.work_id ORDER BY surveyCount DESC,c.work_id LIMIT 20) r "
            + "JOIN catalog_cited_work w ON w.id=r.work_id LEFT JOIN catalog_cited_work_source s ON s.work_id=w.id ORDER BY r.surveyCount DESC,w.id</script>")
    List<Ranked> ranking(@Param("topic") String topic);

    @Select("<script>SELECT p.id,p.title,p.year,p.pdf,p.url " + SCOPE
            + " WHERE c.work_id=#{work} ORDER BY p.year DESC,p.id</script>")
    List<Survey> citing(@Param("topic") String topic, @Param("work") String work);
}
