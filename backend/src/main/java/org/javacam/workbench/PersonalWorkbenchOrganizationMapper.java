package org.javacam.workbench;

import java.util.List;
import tools.jackson.databind.ObjectMapper;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

@Mapper
interface PersonalWorkbenchOrganizationMapper {
    record Task(String id, String username) {}
    record Status(String state, String error) {}
    record Draft(String draftId, String proposals, String selectedId) {
        List<PersonalWorkbenchClassifier.Proposal> plans(ObjectMapper json) {
            return List.of(json.readValue(proposals, PersonalWorkbenchClassifier.Proposal[].class));
        }
    }

    String AWAITING_CHOICE = "awaiting_choice";
    String ELIGIBLE = "(state='queued' OR (state='running' AND lease_until <= CURRENT_TIMESTAMP(6)))";

    @Select("SELECT w.id,w.username FROM personal_workbench_organization q " +
            "JOIN personal_workbench w ON w.id=q.workbench_id WHERE " + ELIGIBLE +
            " ORDER BY q.updated_at,q.workbench_id LIMIT 1")
    Task next();

    @Select("SELECT state,error FROM personal_workbench_organization WHERE workbench_id=#{id}")
    Status status(String id);

    @Select("SELECT state,error FROM personal_workbench_organization WHERE workbench_id=#{id} FOR UPDATE")
    Status lockStatus(String id);

    @Select("""
        SELECT draft_id,proposals,selected_id
        FROM personal_workbench_organization_draft WHERE workbench_id=#{id}
        """)
    Draft draft(String id);

    @Insert("""
        INSERT INTO personal_workbench_organization_draft(workbench_id,draft_id,proposals)
        VALUES(#{id},#{draftId},#{proposals})
        ON DUPLICATE KEY UPDATE draft_id=#{draftId},proposals=#{proposals},selected_id=NULL
        """)
    void saveDraft(String id, String draftId, String proposals);

    @Insert("""
        INSERT INTO personal_workbench_organization(workbench_id) VALUES(#{id})
        ON DUPLICATE KEY UPDATE
        updated_at=IF(state IN ('semantic','failed'),CURRENT_TIMESTAMP(6),updated_at),
        error=IF(state IN ('semantic','failed'),NULL,error),
        state=IF(state IN ('semantic','failed'),'queued',state)
        """)
    void enqueue(String id);

    @Update("UPDATE personal_workbench_organization SET state='running',lease_token=#{lease}, " +
            "lease_until=CURRENT_TIMESTAMP(6) + INTERVAL 8 MINUTE,updated_at=CURRENT_TIMESTAMP(6) " +
            "WHERE workbench_id=#{id} AND " + ELIGIBLE)
    int claim(String id, String lease);

    @Update("UPDATE personal_workbench_organization SET state='" + AWAITING_CHOICE + "',error=NULL," +
            "lease_token=NULL,lease_until=NULL,updated_at=CURRENT_TIMESTAMP(6) " +
            "WHERE workbench_id=#{id} AND state='running' AND lease_token=#{lease}")
    int awaitSelection(String id, String lease);

    @Update("""
        UPDATE personal_workbench_organization q
        JOIN personal_workbench_organization_draft d ON d.workbench_id=q.workbench_id
        SET d.selected_id=#{proposalId},q.state='queued',
            q.error=NULL,q.updated_at=CURRENT_TIMESTAMP(6)
        WHERE q.workbench_id=#{id} AND d.draft_id=#{draftId} AND d.selected_id IS NULL
        """ + " AND q.state='" + AWAITING_CHOICE + "'")
    int confirm(String id, String draftId, String proposalId);

    @Update("""
        UPDATE personal_workbench_organization
        SET state=#{state},error=#{error},lease_token=NULL,lease_until=NULL,updated_at=CURRENT_TIMESTAMP(6)
        WHERE workbench_id=#{id} AND state='running' AND lease_token=#{lease}
          AND #{state} IN ('semantic','failed')
        """)
    int finish(String id, String lease, String state, String error);
}
