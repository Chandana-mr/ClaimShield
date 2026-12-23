package com.claimshield.repository;

import com.claimshield.model.ClaimRecord;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface ClaimRepository extends JpaRepository<ClaimRecord, Long> {
    Optional<ClaimRecord> findByClaimNumber(String claimNumber);
    List<ClaimRecord> findByRiskLevelOrderByRiskScoreDesc(String riskLevel);
    List<ClaimRecord> findByPolicyNumber(String policyNumber);
}
